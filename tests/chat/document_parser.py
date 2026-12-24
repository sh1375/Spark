"""Run with deploy/document-scanner on PYTHONPATH plus the fixture writers."""

import bz2, gzip, io, lzma, tarfile, zipfile, unittest
import docx, pptx, xlsxwriter, xlwt, py7zr, pikepdf
from odf.opendocument import (
    OpenDocumentText,
    OpenDocumentSpreadsheet,
    OpenDocumentPresentation,
)
from inspect_file import validate


def zipped(name, content):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(name, content)
    return buf.getvalue()


def pdf(active=False):
    buf = io.BytesIO()
    with pikepdf.new() as obj:
        obj.add_blank_page()
        if active:
            obj.Root.OpenAction = pikepdf.Dictionary(
                S=pikepdf.Name.JavaScript, JS="ignored"
            )
        obj.save(buf)
    return buf.getvalue()


def fixtures():
    yield "pdf", pdf()
    yield "txt", b"notes"
    yield "csv", b"name,count\nitem,1\n"
    yield "rtf", rb"{\rtf1\ansi test}"
    for ext, creator in [
        ("docx", docx.Document),
        ("pptx", pptx.Presentation),
        ("odt", OpenDocumentText),
        ("ods", OpenDocumentSpreadsheet),
        ("odp", OpenDocumentPresentation),
    ]:
        out = io.BytesIO()
        creator().save(out)
        yield ext, out.getvalue()
    out = io.BytesIO()
    book = xlwt.Workbook()
    book.add_sheet("Sheet1").write(0, 0, "hello")
    book.save(out)
    yield "xls", out.getvalue()
    out = io.BytesIO()
    with xlsxwriter.Workbook(out) as book:
        book.add_worksheet().write(0, 0, "hello")
    yield "xlsx", out.getvalue()
    yield "zip", zipped("notes.zip", zipped("doc.txt", b"notes"))
    out = io.BytesIO()
    with py7zr.SevenZipFile(out, "w") as z:
        z.writestr(b"hello", "notes.txt")
    yield "7z", out.getvalue()
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w") as t:
        entry = tarfile.TarInfo("notes.txt")
        entry.size = 5
        t.addfile(entry, io.BytesIO(b"hello"))
    yield "tar", out.getvalue()
    yield "tar.gz", gzip.compress(out.getvalue())
    yield "gz", gzip.compress(b"notes")
    yield "xz", lzma.compress(b"notes")
    yield "bz2", bz2.compress(b"notes")


class Documents(unittest.TestCase):
    def test_link_and_expansion_budget(self):
        from inspect_file import Budget

        out = io.BytesIO()
        with tarfile.open(fileobj=out, mode="w") as archive:
            link = tarfile.TarInfo("shortcut.txt")
            link.type = tarfile.SYMTYPE
            link.linkname = "elsewhere.txt"
            archive.addfile(link)
        with self.assertRaises(ValueError):
            validate(out.getvalue(), "tar")
        budget = Budget()
        budget.left = 7
        budget.consume([b"1234"], 4)
        with self.assertRaises(ValueError):
            budget.consume([b"5678"], 4)

    def test_valid(self):
        for ext, data in fixtures():
            with self.subTest(ext=ext):
                validate(data, ext)

    def test_encrypted_and_count(self):
        encrypted = io.BytesIO()
        with py7zr.SevenZipFile(
            encrypted, "w", password="synthetic", header_encryption=True
        ) as z:
            z.writestr(b"hello", "notes.txt")
        with self.assertRaises(Exception):
            validate(encrypted.getvalue(), "7z")
        many = io.BytesIO()
        with zipfile.ZipFile(many, "w") as archive:
            for n in range(513):
                archive.writestr(str(n) + ".txt", b"hello")
        with self.assertRaises(ValueError):
            validate(many.getvalue(), "zip")

    def test_reject(self):
        nested = zipped("a.txt", b"test")
        for _ in range(4):
            nested = zipped("a.zip", nested)
        for ext, data in [
            ("pdf", pdf(True)),
            ("pdf", b"%PDF-fake"),
            ("docx", zipped("file.txt", b"hello")),
            ("csv", b"a,b\n1,=2\n"),
            ("zip", nested),
            ("zip", zipped("../a.txt", b"hello")),
            ("zip", zipped("a.txt", b"MZfake")),
            ("zip", zipped("a.txt", b"x" * 500000)),
            ("zip", zipped("a.exe", b"abc")),
        ]:
            with self.subTest(ext=ext), self.assertRaises(Exception):
                validate(data, ext)


if __name__ == "__main__":
    unittest.main()
