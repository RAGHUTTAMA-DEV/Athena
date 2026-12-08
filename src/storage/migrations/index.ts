import { Database } from 'sqlite';

/**
 * Athena versioned migrations.
 *
 * Each migration has a monotonically increasing version. The runner
 * (src/storage/database.ts) applies migrations with version > PRAGMA user_version
 * inside one transaction per migration and records them in schema_migrations.
 *
 * Migration 1 ("v1_baseline") reproduces the Athena V1 schema exactly as the
 * V1 code created it (idempotent DDL). It exists so that:
 *   - fresh databases get the full V1 schema through the migration runner, and
 *   - populated V1 databases (user_version = 0, tables already present)
 *     pass through it as a no-op and land on the same baseline.
 *
 * Migration 2 ("v2_p1_agent_foundation") adds the V2 P1 entities:
 * workspaces, projects, users, agent_profiles, agent_profile_versions,
 * and binds scoped_memory rows to workspace/project/agent (nullable;
 * NULL = cross-workspace, which preserves V1 visibility semantics).
 */

export interface Migration {
  version: number;
  name: string;
  up: (db: Database) => Promise<void>;
}

/** Execute DDL that may already be applied (ALTER TABLE ADD COLUMN etc.). */
async function tryExec(db: Database, sql: string): Promise<void> {
  try {
    await db.exec(sql);
  } catch {
    // Idempotent guard: column/table/index already exists.
  }
}

const V1_BASELINE_DDL = `
  CREATE TABLE IF NOT EXISTS episodic_memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    timestamp INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_episodic_session ON episodic_memory(session_id);

  CREATE VIRTUAL TABLE IF NOT EXISTS episodic_fts USING fts5(
    session_id,
    role,
    content,
    content='episodic_memory',
    content_rowid='id'
  );

  CREATE TRIGGER IF NOT EXISTS episodic_ai AFTER INSERT ON episodic_memory BEGIN
    INSERT INTO episodic_fts(rowid, session_id, role, content)
    VALUES (new.id, new.session_id, new.role, new.content);
  END;

  CREATE TRIGGER IF NOT EXISTS episodic_ad AFTER DELETE ON episodic_memory BEGIN
    INSERT INTO episodic_fts(episodic_fts, rowid, session_id, role, content)
    VALUES ('delete', old.id, old.session_id, old.role, old.content);
  END;

  CREATE TRIGGER IF NOT EXISTS episodic_au AFTER UPDATE ON episodic_memory BEGIN
    INSERT INTO episodic_fts(episodic_fts, rowid, session_id, role, content)
    VALUES ('delete', old.id, old.session_id, old.role, old.content);
    INSERT INTO episodic_fts(rowid, session_id, role, content)
    VALUES (new.id, new.session_id, new.role, new.content);
  END;

  CREATE TABLE IF NOT EXISTS semantic_memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fact TEXT NOT NULL,
    embedding TEXT NOT NULL,
    tags TEXT,
    timestamp INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_semantic_timestamp ON semantic_memory(timestamp);

  CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id TEXT PRIMARY KEY,
    prompt TEXT NOT NULL,
    schedule TEXT NOT NULL,
    session_id TEXT NOT NULL,
    last_run INTEGER,
    next_run INTEGER NOT NULL,
    active INTEGER DEFAULT 1,
    timezone TEXT DEFAULT 'UTC',
    locked_by TEXT,
    locked_at INTEGER,
    lease_timeout_ms INTEGER DEFAULT 60000,
    priority TEXT DEFAULT 'normal'
  );

  CREATE TABLE IF NOT EXISTS event_log (
    id TEXT PRIMARY KEY,
    topic TEXT NOT NULL,
    idempotency_key TEXT,
    payload TEXT,
    status TEXT DEFAULT 'processed',
    source TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_event_log_topic ON event_log(topic);
  CREATE INDEX IF NOT EXISTS idx_event_log_idempotency ON event_log(idempotency_key);

  CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    parent_run_id TEXT,
    root_run_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    task TEXT NOT NULL,
    status TEXT NOT NULL,
    current_turn INTEGER DEFAULT 0,
    budget TEXT,
    usage TEXT,
    idempotency_keys TEXT,
    termination_reason TEXT,
    error TEXT,
    result TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id);
  CREATE INDEX IF NOT EXISTS idx_runs_parent ON runs(parent_run_id);
  CREATE INDEX IF NOT EXISTS idx_runs_root ON runs(root_run_id);
  CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);

  CREATE TABLE IF NOT EXISTS run_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload TEXT NOT NULL,
    timestamp INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_run_events_run_id ON run_events(run_id);

  CREATE TABLE IF NOT EXISTS scoped_memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    fact TEXT NOT NULL,
    tags TEXT,
    confidence REAL DEFAULT 1.0,
    lifecycle TEXT DEFAULT 'active',
    source TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    run_id TEXT,
    session_id TEXT,
    evidence TEXT,
    superseded_by INTEGER,
    embedding TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_scoped_scope ON scoped_memory(scope);
  CREATE INDEX IF NOT EXISTS idx_scoped_lifecycle ON scoped_memory(lifecycle);
  CREATE INDEX IF NOT EXISTS idx_scoped_session ON scoped_memory(session_id);
  CREATE INDEX IF NOT EXISTS idx_scoped_timestamp ON scoped_memory(timestamp);

  CREATE TABLE IF NOT EXISTS skill_registry (
    name TEXT PRIMARY KEY,
    version TEXT DEFAULT '1.0.0',
    description TEXT,
    tags TEXT,
    dependencies TEXT,
    invocations INTEGER DEFAULT 0,
    successes INTEGER DEFAULT 0,
    failures INTEGER DEFAULT 0,
    last_invoked INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
`;

const migrationV1Baseline: Migration = {
  version: 1,
  name: 'v1_baseline',
  up: async (db) => {
    await db.exec(V1_BASELINE_DDL);

    // Column upgrades previously done inline by EpisodicMemory.init().
    for (const alter of [
      'ALTER TABLE episodic_memory ADD COLUMN consolidated INTEGER DEFAULT 0',
      "ALTER TABLE scheduled_jobs ADD COLUMN timezone TEXT DEFAULT 'UTC'",
      'ALTER TABLE scheduled_jobs ADD COLUMN locked_by TEXT',
      'ALTER TABLE scheduled_jobs ADD COLUMN locked_at INTEGER',
      'ALTER TABLE scheduled_jobs ADD COLUMN lease_timeout_ms INTEGER DEFAULT 60000',
      "ALTER TABLE scheduled_jobs ADD COLUMN priority TEXT DEFAULT 'normal'"
    ]) {
      await tryExec(db, alter);
    }

    // Legacy data backfill: unmigrated semantic_memory facts into scoped_memory.
    // Idempotent via the WHERE NOT IN guard.
    await tryExec(db, `
      INSERT INTO scoped_memory (
        scope, fact, tags, confidence, lifecycle, source, timestamp, created_at, updated_at, embedding
      )
      SELECT
        'user' AS scope,
        fact,
        tags,
        0.95 AS confidence,
        'active' AS lifecycle,
        'user' AS source,
        timestamp,
        timestamp AS created_at,
        timestamp AS updated_at,
        embedding
      FROM semantic_memory
      WHERE fact NOT IN (SELECT fact FROM scoped_memory);
    `);
  }
};

const migrationV2P1AgentFoundation: Migration = {
  version: 2,
  name: 'v2_p1_agent_foundation',
  up: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL DEFAULT 'personal',
        root_path TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
        name TEXT NOT NULL,
        root_path TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects(workspace_id);

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        preferences TEXT,
        permissions TEXT,
        relationships TEXT,
        routines TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        identity TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        personality TEXT NOT NULL DEFAULT '',
        capabilities TEXT,
        permissions TEXT,
        preferences TEXT,
        workspace_id INTEGER REFERENCES workspaces(id),
        memory_scope TEXT NOT NULL DEFAULT 'all',
        skills TEXT,
        routines TEXT,
        goals TEXT,
        model_policy TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_profiles_workspace ON agent_profiles(workspace_id);

      CREATE TABLE IF NOT EXISTS agent_profile_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        snapshot TEXT NOT NULL,
        changed_by TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_profile_versions_profile ON agent_profile_versions(profile_id, version);
    `);

    // Bind scoped memory to workspace/project/agent entities.
    // NULL = cross-workspace (preserves V1 visibility for pre-existing rows).
    for (const alter of [
      'ALTER TABLE scoped_memory ADD COLUMN workspace_id INTEGER REFERENCES workspaces(id)',
      'ALTER TABLE scoped_memory ADD COLUMN project_id INTEGER REFERENCES projects(id)',
      'ALTER TABLE scoped_memory ADD COLUMN agent_id TEXT'
    ]) {
      await tryExec(db, alter);
    }
    await tryExec(db, 'CREATE INDEX IF NOT EXISTS idx_scoped_workspace ON scoped_memory(workspace_id)');
    await tryExec(db, 'CREATE INDEX IF NOT EXISTS idx_scoped_project ON scoped_memory(project_id)');
  }
};

const migrationV2P2PersistentAutonomy: Migration = {
  version: 3,
  name: 'v2_p2_persistent_autonomy',
  up: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        workspace_id INTEGER REFERENCES workspaces(id),
        project_id INTEGER REFERENCES projects(id),
        title TEXT NOT NULL,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'proposed',
        priority TEXT NOT NULL DEFAULT 'normal',
        deadline INTEGER,
        progress REAL DEFAULT 0.0,
        dependencies TEXT,
        artifacts TEXT,
        budget TEXT,
        usage TEXT,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_goals_workspace ON goals(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_goals_project ON goals(project_id);
      CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status);

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        goal_id TEXT NOT NULL REFERENCES goals(id),
        parent_task_id TEXT REFERENCES tasks(id),
        title TEXT NOT NULL,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        priority TEXT NOT NULL DEFAULT 'normal',
        dependencies TEXT,
        assigned_agent_id TEXT REFERENCES agent_profiles(id),
        attempts INTEGER DEFAULT 0,
        max_attempts INTEGER DEFAULT 3,
        result TEXT,
        error TEXT,
        recurring TEXT,
        delegated INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_goal ON tasks(goal_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);

      CREATE TABLE IF NOT EXISTS run_waits (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(run_id),
        wait_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'waiting',
        event_pattern TEXT,
        matcher_criteria TEXT,
        deadline INTEGER,
        wait_result TEXT,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_run_waits_run ON run_waits(run_id);
      CREATE INDEX IF NOT EXISTS idx_run_waits_status ON run_waits(status);
      CREATE INDEX IF NOT EXISTS idx_run_waits_deadline ON run_waits(deadline);
    `);

    // Add goal_id and task_id to runs
    for (const alter of [
      'ALTER TABLE runs ADD COLUMN goal_id TEXT REFERENCES goals(id)',
      'ALTER TABLE runs ADD COLUMN task_id TEXT REFERENCES tasks(id)'
    ]) {
      await tryExec(db, alter);
    }
    await tryExec(db, 'CREATE INDEX IF NOT EXISTS idx_runs_goal ON runs(goal_id)');
    await tryExec(db, 'CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id)');
  }
};

const migrationV2P3MemoryContext: Migration = {
  version: 4,
  name: 'v2_p3_memory_context',
  up: async (db) => {
    // 1. Scoped memory enhancements
    for (const alter of [
      "ALTER TABLE scoped_memory ADD COLUMN memory_type TEXT DEFAULT 'fact'",
      'ALTER TABLE scoped_memory ADD COLUMN goal_id TEXT REFERENCES goals(id)',
      "ALTER TABLE scoped_memory ADD COLUMN security_status TEXT DEFAULT 'clean'",
      'ALTER TABLE scoped_memory ADD COLUMN quarantine_reason TEXT'
    ]) {
      await tryExec(db, alter);
    }
    await tryExec(db, 'CREATE INDEX IF NOT EXISTS idx_scoped_memory_type ON scoped_memory(memory_type)');
    await tryExec(db, 'CREATE INDEX IF NOT EXISTS idx_scoped_goal ON scoped_memory(goal_id)');
    await tryExec(db, 'CREATE INDEX IF NOT EXISTS idx_scoped_security ON scoped_memory(security_status)');

    // 2. Universal Session Search backing table
    await db.exec(`
      CREATE TABLE IF NOT EXISTS session_search_entries (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        content_text TEXT NOT NULL,
        session_id TEXT,
        run_id TEXT,
        goal_id TEXT,
        task_id TEXT,
        workspace_id INTEGER,
        project_id INTEGER,
        agent_id TEXT,
        metadata TEXT,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sse_category ON session_search_entries(category);
      CREATE INDEX IF NOT EXISTS idx_sse_session ON session_search_entries(session_id);
      CREATE INDEX IF NOT EXISTS idx_sse_run ON session_search_entries(run_id);
      CREATE INDEX IF NOT EXISTS idx_sse_goal ON session_search_entries(goal_id);
      CREATE INDEX IF NOT EXISTS idx_sse_workspace ON session_search_entries(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_sse_project ON session_search_entries(project_id);
      CREATE INDEX IF NOT EXISTS idx_sse_timestamp ON session_search_entries(timestamp);

      CREATE VIRTUAL TABLE IF NOT EXISTS session_search_fts USING fts5(
        entry_id UNINDEXED,
        category,
        content_text,
        session_id,
        run_id,
        goal_id,
        task_id,
        workspace_id,
        project_id,
        agent_id
      );

      CREATE TRIGGER IF NOT EXISTS trg_sse_ai AFTER INSERT ON session_search_entries BEGIN
        INSERT INTO session_search_fts(entry_id, category, content_text, session_id, run_id, goal_id, task_id, workspace_id, project_id, agent_id)
        VALUES (new.id, new.category, new.content_text, new.session_id, new.run_id, new.goal_id, new.task_id, new.workspace_id, new.project_id, new.agent_id);
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sse_ad AFTER DELETE ON session_search_entries BEGIN
        DELETE FROM session_search_fts WHERE entry_id = old.id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sse_au AFTER UPDATE ON session_search_entries BEGIN
        DELETE FROM session_search_fts WHERE entry_id = old.id;
        INSERT INTO session_search_fts(entry_id, category, content_text, session_id, run_id, goal_id, task_id, workspace_id, project_id, agent_id)
        VALUES (new.id, new.category, new.content_text, new.session_id, new.run_id, new.goal_id, new.task_id, new.workspace_id, new.project_id, new.agent_id);
      END;
    `);

    // 3. Backfill session_search_entries from existing episodic_memory and run_events if present
    try {
      await db.exec(`
        INSERT OR IGNORE INTO session_search_entries (id, category, content_text, session_id, timestamp)
        SELECT 'msg_' || id, 'message', content, session_id, timestamp FROM episodic_memory;

        INSERT OR IGNORE INTO session_search_entries (id, category, content_text, run_id, timestamp)
        SELECT 'event_' || id, event_type, payload, run_id, timestamp FROM run_events;
      `);
    } catch {
      // Best-effort backfill
    }
  }
};

const migrationV2P4BResearchRagDocuments: Migration = {
  version: 5,
  name: 'v2_p4b_research_rag_documents',
  up: async (db) => {
    // 1. Vector store backing table.
    //
    // Embeddings are stored as JSON arrays locally (same representation the V1
    // semantic_memory/scoped_memory tables already use, so the in-process
    // cosine search stays consistent). P12 swaps this store for pgvector
    // behind the same VectorStore interface.
    await db.exec(`
      CREATE TABLE IF NOT EXISTS vector_embeddings (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        ref_id TEXT,
        text TEXT NOT NULL,
        embedding TEXT NOT NULL,
        dims INTEGER NOT NULL,
        model TEXT NOT NULL,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_vector_namespace ON vector_embeddings(namespace);
      CREATE INDEX IF NOT EXISTS idx_vector_ref ON vector_embeddings(ref_id);
      CREATE INDEX IF NOT EXISTS idx_vector_model ON vector_embeddings(model);
      CREATE INDEX IF NOT EXISTS idx_vector_dims ON vector_embeddings(dims);
    `);

    // 2. Ingested research documents (RAG sources).
    await db.exec(`
      CREATE TABLE IF NOT EXISTS research_documents (
        id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL,
        source_uri TEXT NOT NULL,
        title TEXT,
        format TEXT,
        content_hash TEXT NOT NULL,
        chunk_count INTEGER DEFAULT 0,
        char_count INTEGER DEFAULT 0,
        workspace_id INTEGER REFERENCES workspaces(id),
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_research_docs_uri ON research_documents(source_uri);
      CREATE INDEX IF NOT EXISTS idx_research_docs_hash ON research_documents(content_hash);
      CREATE INDEX IF NOT EXISTS idx_research_docs_workspace ON research_documents(workspace_id);
    `);
  }
};

const migrationV2P4CBrowserProfiles: Migration = {
  version: 6,
  name: 'v2_p4c_browser_profiles',
  up: async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS browser_profiles (
        id TEXT PRIMARY KEY,
        agent_id TEXT,
        task_id TEXT,
        name TEXT NOT NULL,
        user_data_dir TEXT NOT NULL,
        cookies_count INTEGER DEFAULT 0,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_browser_profiles_agent ON browser_profiles(agent_id);
      CREATE INDEX IF NOT EXISTS idx_browser_profiles_task ON browser_profiles(task_id);
      CREATE INDEX IF NOT EXISTS idx_browser_profiles_name ON browser_profiles(name);
    `);
  }
};

const migrationV2P5Learning: Migration = {
  version: 7,
  name: 'v2_p5_learning',
  up: async (db) => {
    // 1. Routines table (Spec Section 30)
    await db.exec(`
      CREATE TABLE IF NOT EXISTS routines (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        trigger_type TEXT NOT NULL,
        trigger_config TEXT NOT NULL,
        workflow TEXT NOT NULL,
        conditions TEXT,
        permissions TEXT,
        enabled INTEGER DEFAULT 1,
        success_rate REAL DEFAULT 1.0,
        invocations INTEGER DEFAULT 0,
        last_run_at INTEGER,
        history TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_routines_trigger_type ON routines(trigger_type);
      CREATE INDEX IF NOT EXISTS idx_routines_enabled ON routines(enabled);
    `);

    // 2. Learned workflows table (Spec Section 31)
    await db.exec(`
      CREATE TABLE IF NOT EXISTS learned_workflows (
        id TEXT PRIMARY KEY,
        intent TEXT NOT NULL,
        steps TEXT NOT NULL,
        dependencies TEXT,
        conditions TEXT,
        required_permissions TEXT,
        expected_outcome TEXT,
        failure_handling TEXT,
        source_run_id TEXT REFERENCES runs(run_id),
        status TEXT NOT NULL,
        review_notes TEXT,
        reviewed_by TEXT,
        reviewed_at INTEGER,
        success_rate REAL DEFAULT 1.0,
        invocations INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_learned_workflows_status ON learned_workflows(status);
      CREATE INDEX IF NOT EXISTS idx_learned_workflows_run ON learned_workflows(source_run_id);
    `);

    // 3. Skill records table with progressive disclosure & telemetry (Spec Section 29)
    await db.exec(`
      CREATE TABLE IF NOT EXISTS skill_records (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        version TEXT NOT NULL DEFAULT '1.0.0',
        description TEXT,
        tags TEXT,
        dependencies TEXT,
        permissions TEXT,
        triggers TEXT,
        content_path TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        invocations INTEGER DEFAULT 0,
        success_count INTEGER DEFAULT 0,
        failure_count INTEGER DEFAULT 0,
        success_rate REAL DEFAULT 1.0,
        last_used_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_skill_records_name ON skill_records(name);
      CREATE INDEX IF NOT EXISTS idx_skill_records_status ON skill_records(status);
    `);
  }
};

const migrationV2P6MultiAgent: Migration = {
  version: 8,
  name: 'v2_p6_multi_agent',
  up: async (db) => {
    // 1. Agent messages table (Spec Section 34 - A2A Durable Mailbox)
    await db.exec(`
      CREATE TABLE IF NOT EXISTS agent_messages (
        id TEXT PRIMARY KEY,
        sender_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        message_type TEXT NOT NULL,
        goal_id TEXT,
        task_id TEXT,
        run_id TEXT,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        reply_to_id TEXT,
        created_at INTEGER NOT NULL,
        processed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_agent_messages_recipient ON agent_messages(recipient_id);
      CREATE INDEX IF NOT EXISTS idx_agent_messages_sender ON agent_messages(sender_id);
      CREATE INDEX IF NOT EXISTS idx_agent_messages_goal ON agent_messages(goal_id);
      CREATE INDEX IF NOT EXISTS idx_agent_messages_task ON agent_messages(task_id);
      CREATE INDEX IF NOT EXISTS idx_agent_messages_status ON agent_messages(status);
      CREATE INDEX IF NOT EXISTS idx_agent_messages_reply ON agent_messages(reply_to_id);
    `);

    // 2. Agent teams table (Spec Section 32 - Optional teams with justification)
    await db.exec(`
      CREATE TABLE IF NOT EXISTS agent_teams (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        justification TEXT NOT NULL,
        lead_agent_id TEXT NOT NULL,
        member_agent_ids TEXT NOT NULL,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_teams_lead ON agent_teams(lead_agent_id);
    `);
  }
};

const migrationV2P7ProactiveAgent: Migration = {
  version: 9,
  name: 'v2_p7_proactive_agent',
  up: async (db) => {
    // 1. Durable agent events table (Spec Section 37)
    await db.exec(`
      CREATE TABLE IF NOT EXISTS durable_agent_events (
        id TEXT PRIMARY KEY,
        topic TEXT NOT NULL,
        trace_id TEXT,
        agent_id TEXT,
        goal_id TEXT,
        task_id TEXT,
        run_id TEXT,
        idempotency_key TEXT,
        payload TEXT NOT NULL,
        priority TEXT NOT NULL,
        source TEXT NOT NULL,
        status TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 3,
        error_message TEXT,
        timestamp INTEGER NOT NULL,
        processed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_durable_agent_events_topic ON durable_agent_events(topic);
      CREATE INDEX IF NOT EXISTS idx_durable_agent_events_idemp ON durable_agent_events(idempotency_key);
      CREATE INDEX IF NOT EXISTS idx_durable_agent_events_status ON durable_agent_events(status);
      CREATE INDEX IF NOT EXISTS idx_durable_agent_events_goal ON durable_agent_events(goal_id);
      CREATE INDEX IF NOT EXISTS idx_durable_agent_events_agent ON durable_agent_events(agent_id);
      CREATE INDEX IF NOT EXISTS idx_durable_agent_events_priority ON durable_agent_events(priority);
      CREATE INDEX IF NOT EXISTS idx_durable_agent_events_timestamp ON durable_agent_events(timestamp);
    `);

    // 2. Webhook endpoints & receipts (Spec Section 66)
    await db.exec(`
      CREATE TABLE IF NOT EXISTS webhook_endpoints (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        secret TEXT NOT NULL,
        allowed_topics TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        require_signature INTEGER NOT NULL DEFAULT 1,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS webhook_receipts (
        id TEXT PRIMARY KEY,
        endpoint_id TEXT NOT NULL,
        idempotency_key TEXT,
        signature TEXT,
        timestamp INTEGER NOT NULL,
        status TEXT NOT NULL,
        source_ip TEXT,
        payload_hash TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_webhook_receipts_endpoint ON webhook_receipts(endpoint_id);
      CREATE INDEX IF NOT EXISTS idx_webhook_receipts_idemp ON webhook_receipts(idempotency_key);
      CREATE INDEX IF NOT EXISTS idx_webhook_receipts_created ON webhook_receipts(created_at);
    `);

    // 3. Heartbeat logs table (Spec Section 36)
    await db.exec(`
      CREATE TABLE IF NOT EXISTS heartbeat_logs (
        id TEXT PRIMARY KEY,
        agent_id TEXT,
        woke_agent INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        cost_usd REAL NOT NULL DEFAULT 0.0,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        active_goals_count INTEGER NOT NULL DEFAULT 0,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_heartbeat_logs_agent ON heartbeat_logs(agent_id);
      CREATE INDEX IF NOT EXISTS idx_heartbeat_logs_timestamp ON heartbeat_logs(timestamp);
    `);
  }
};

/**
 * Migration 10: V2 P8 Communication (channels, conversations, participants, channel messages, calendar events).
 */
export const migrationV2P8Communication: Migration = {
  version: 10,
  name: 'v2_p8_communication',
  up: async (db: Database) => {
    // 1. Channels
    await db.exec(`
      CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        config TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_channels_type ON channels(type);
    `);

    // 2. Conversations
    await db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        external_thread_id TEXT NOT NULL,
        title TEXT,
        active_session_id TEXT,
        active_goal_id TEXT,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_channel ON conversations(channel_id);
      CREATE INDEX IF NOT EXISTS idx_conversations_thread ON conversations(external_thread_id);
    `);

    // 3. Participants
    await db.exec(`
      CREATE TABLE IF NOT EXISTS participants (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        external_user_id TEXT NOT NULL,
        display_name TEXT,
        role TEXT NOT NULL DEFAULT 'stranger',
        permissions TEXT,
        metadata TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_participants_conv ON participants(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_participants_user ON participants(external_user_id);
    `);

    // 4. Channel Messages
    await db.exec(`
      CREATE TABLE IF NOT EXISTS channel_messages (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        direction TEXT NOT NULL,
        sender_id TEXT,
        recipient_id TEXT,
        content TEXT NOT NULL,
        attachments TEXT,
        status TEXT NOT NULL,
        reply_to_id TEXT,
        metadata TEXT,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_channel_messages_conv ON channel_messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_channel_messages_timestamp ON channel_messages(timestamp);
      CREATE INDEX IF NOT EXISTS idx_channel_messages_status ON channel_messages(status);
    `);

    // 5. Calendar Events
    await db.exec(`
      CREATE TABLE IF NOT EXISTS calendar_events (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT,
        start_time INTEGER NOT NULL,
        end_time INTEGER NOT NULL,
        location TEXT,
        attendees TEXT,
        reminders TEXT,
        status TEXT NOT NULL DEFAULT 'confirmed',
        goal_id TEXT,
        task_id TEXT,
        scheduled_job_id TEXT,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_calendar_start ON calendar_events(start_time);
      CREATE INDEX IF NOT EXISTS idx_calendar_goal ON calendar_events(goal_id);
    `);
  }
};

/**
 * Migration 11: V2 P9 Multimodal and Voice (multimodal_artifacts for images, audio, PDF, and generated media).
 */
export const migrationV2P9MultimodalVoice: Migration = {
  version: 11,
  name: 'v2_p9_multimodal_voice',
  up: async (db: Database) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS multimodal_artifacts (
        id TEXT PRIMARY KEY,
        media_type TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_path TEXT NOT NULL,
        source TEXT,
        transcription TEXT,
        caption TEXT,
        metadata TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_multimodal_type ON multimodal_artifacts(media_type);
      CREATE INDEX IF NOT EXISTS idx_multimodal_source ON multimodal_artifacts(source);
      CREATE INDEX IF NOT EXISTS idx_multimodal_created ON multimodal_artifacts(created_at);
    `);
  }
};

/**
 * Migration 12: V2 P11 Reliability (approvals, versioned artifacts, replay_logs).
 */
export const migrationV2P11Reliability: Migration = {
  version: 12,
  name: 'v2_p11_reliability',
  up: async (db: Database) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        action TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        explanation TEXT NOT NULL,
        proposed_action TEXT NOT NULL,
        status TEXT NOT NULL,
        channel_id TEXT,
        run_id TEXT,
        goal_id TEXT,
        task_id TEXT,
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER,
        resolution_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
      CREATE INDEX IF NOT EXISTS idx_approvals_run ON approvals(run_id);
      CREATE INDEX IF NOT EXISTS idx_approvals_goal ON approvals(goal_id);
      CREATE INDEX IF NOT EXISTS idx_approvals_created ON approvals(created_at);

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        current_version INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        file_path TEXT,
        content_text TEXT,
        agent_id TEXT,
        run_id TEXT,
        goal_id TEXT,
        task_id TEXT,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifacts_type ON artifacts(type);
      CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_goal ON artifacts(goal_id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_name ON artifacts(name);

      CREATE TABLE IF NOT EXISTS artifact_versions (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        file_path TEXT,
        content_text TEXT,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY(artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_art_vers_art ON artifact_versions(artifact_id);
      CREATE INDEX IF NOT EXISTS idx_art_vers_created ON artifact_versions(created_at);

      CREATE TABLE IF NOT EXISTS replay_logs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        model_input TEXT,
        model_output TEXT,
        tool_calls TEXT,
        tool_outputs TEXT,
        state_diff TEXT,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_replay_run ON replay_logs(run_id);
      CREATE INDEX IF NOT EXISTS idx_replay_time ON replay_logs(timestamp);
    `);
  }
};

const migrationV2P13Workflows: Migration = {
  version: 13,
  name: 'v2_p13_workflows',
  up: async (db: Database) => {
    await tryExec(db, `
      CREATE TABLE IF NOT EXISTS workflow_definitions (
        id           TEXT NOT NULL,
        version      INTEGER NOT NULL,
        name         TEXT NOT NULL,
        description  TEXT,
        definition   TEXT NOT NULL,
        created_at   INTEGER NOT NULL,
        deleted_at   INTEGER,
        PRIMARY KEY (id, version)
      );
      CREATE INDEX IF NOT EXISTS idx_wf_def_id ON workflow_definitions(id);

      CREATE TABLE IF NOT EXISTS workflow_runs (
        run_id        TEXT PRIMARY KEY,
        workflow_id   TEXT NOT NULL,
        version       INTEGER NOT NULL,
        parent_run_id TEXT,
        inputs        TEXT NOT NULL,
        status        TEXT NOT NULL,
        error         TEXT,
        started_at    INTEGER NOT NULL,
        finished_at   INTEGER,
        FOREIGN KEY (workflow_id, version) REFERENCES workflow_definitions(id, version)
      );
      CREATE INDEX IF NOT EXISTS idx_wf_run_wf ON workflow_runs(workflow_id);
      CREATE INDEX IF NOT EXISTS idx_wf_run_status ON workflow_runs(status);

      CREATE TABLE IF NOT EXISTS workflow_node_outputs (
        run_id      TEXT NOT NULL,
        node_id     TEXT NOT NULL,
        status      TEXT NOT NULL,
        output      TEXT,
        error       TEXT,
        started_at  INTEGER,
        finished_at INTEGER,
        PRIMARY KEY (run_id, node_id),
        FOREIGN KEY (run_id) REFERENCES workflow_runs(run_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS workflow_blackboard (
        run_id      TEXT NOT NULL,
        key         TEXT NOT NULL,
        value       TEXT NOT NULL,
        created_by  TEXT,
        updated_at  INTEGER NOT NULL,
        PRIMARY KEY (run_id, key),
        FOREIGN KEY (run_id) REFERENCES workflow_runs(run_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_wf_bb_run ON workflow_blackboard(run_id);

      CREATE TABLE IF NOT EXISTS integration_credentials (
        service_id      TEXT PRIMARY KEY,
        encrypted_token TEXT NOT NULL,
        token_type      TEXT NOT NULL,
        scopes          TEXT,
        expires_at      INTEGER,
        refresh_token   TEXT,
        updated_at      INTEGER NOT NULL
      );
    `);
  }
};

const migrationV2P13aPairing: Migration = {
  version: 14,
  name: 'v2_p13a_pairing',
  up: async (db: Database) => {
    await tryExec(db, `
      CREATE TABLE IF NOT EXISTS pairing_requests (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        external_user_id TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        last_notified_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pairing_channel_user ON pairing_requests(channel, external_user_id);
      CREATE INDEX IF NOT EXISTS idx_pairing_status ON pairing_requests(status);

      CREATE TABLE IF NOT EXISTS channel_allowlist (
        channel TEXT NOT NULL,
        external_user_id TEXT NOT NULL,
        role TEXT NOT NULL,
        approved_at INTEGER NOT NULL,
        PRIMARY KEY (channel, external_user_id)
      );
    `);
  }
};

const migrationV2P13cOperations: Migration = {
  version: 15,
  name: 'v2_p13c_operations',
  up: async (db: Database) => {
    await tryExec(db, `
      CREATE TABLE IF NOT EXISTS run_jobs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        worker_id TEXT,
        lease_expires_at INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        idempotency_key TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_run_jobs_status ON run_jobs(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_run_jobs_lease ON run_jobs(status, lease_expires_at);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        target TEXT,
        details TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_type ON audit_logs(event_type, created_at);

      CREATE TABLE IF NOT EXISTS budget_usage (
        scope_key TEXT NOT NULL,
        day_key TEXT NOT NULL,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        requests_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (scope_key, day_key)
      );
    `);
  }
};

const migrationV2P13dApprovalRules: Migration = {
  version: 16,
  name: 'v2_p13d_approval_rules',
  up: async (db: Database) => {
    await tryExec(db, `
      CREATE TABLE IF NOT EXISTS approval_rules (
        id TEXT PRIMARY KEY,
        tool TEXT NOT NULL,
        pattern TEXT NOT NULL,
        scope TEXT NOT NULL,
        decision TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_approval_rules_tool ON approval_rules(tool);
    `);
  }
};

export const MIGRATIONS: Migration[] = [
  migrationV1Baseline,
  migrationV2P1AgentFoundation,
  migrationV2P2PersistentAutonomy,
  migrationV2P3MemoryContext,
  migrationV2P4BResearchRagDocuments,
  migrationV2P4CBrowserProfiles,
  migrationV2P5Learning,
  migrationV2P6MultiAgent,
  migrationV2P7ProactiveAgent,
  migrationV2P8Communication,
  migrationV2P9MultimodalVoice,
  migrationV2P11Reliability,
  migrationV2P13Workflows,
  migrationV2P13aPairing,
  migrationV2P13cOperations,
  migrationV2P13dApprovalRules
];


