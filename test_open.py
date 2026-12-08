import docx

doc = docx.Document(r"C:\Users\raghu\Documents\Athena\repaired_original.docx")
print(f"Paragraphs count: {len(doc.paragraphs)}")
print(f"Tables count: {len(doc.tables)}")
print(f"Inline shapes count: {len(doc.inline_shapes)}")
