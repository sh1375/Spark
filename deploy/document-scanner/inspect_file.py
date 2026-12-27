"""One disposable, networkless worker. Never extract a pathname to disk."""

import ctypes, hashlib, struct
import subprocess, tempfile, shutil
import bz2, csv, gzip, io, lzma, re, sys, zipfile, stat
import libarchive, olefile, pikepdf
from defusedxml.ElementTree import fromstring
from oletools.olevba import VBA_Parser
from oletools.rtfobj import RtfObjParser

encrypted = libarchive.ffi.libarchive.archive_entry_is_encrypted
encrypted.argtypes = [ctypes.c_void_p]
encrypted.restype = ctypes.c_int

LIMIT = 100 * 1024**2
OFFICE = {
    "docx": "word/document.xml",
    "xlsx": "xl/workbook.xml",
    "pptx": "ppt/presentation.xml",
}
ODF = {"odt": "text", "ods": "spreadsheet", "odp": "presentation"}
ARCHIVE = {"zip", "7z", "rar", "tar", "tar.gz", "gz", "bz2", "xz"}


def require(value):
    if not value:
        raise ValueError("rejected")


class Budget:
    def __init__(self):
        self.password = None
        self.decrypted = False
        self.output = None
        self.left = LIMIT
        self.entries = 512

    def consume(self, blocks, compressed):
        output = bytearray()
        for block in blocks:
            self.left -= len(block)
            require(
                self.left >= 0 and len(output) + len(block) <= max(1, compressed) * 100
            )
            output.extend(block)
        return bytes(output)

    def member(self, path, seen):
        self.entries -= 1
        require(
            self.entries >= 0
            and path
            and len(path) <= 512
            and not re.search(r"[\\:\x00-\x1f]", path)
        )
        require(
            all(
                p not in ("", "..", ".") and p == p.rstrip(" .")
                for p in path.rstrip("/").split("/")
            )
        )
        require(path.casefold() not in seen)
        seen.add(path.casefold())


def preflight_archive_metadata(data, fmt, password, budget):
    # A separate header pass before application-level extraction. Reject unknown
    # file sizes and excessive declared total/count; never allocate using metadata.
    # Solid archive readers may internally decompress headers while enumerating;
    # the worker's CPU/RAM limits still apply. Streaming byte limits remain mandatory.
    remaining_entries = budget.entries
    declared_bytes = 0
    seen = set()
    with libarchive.memory_reader(
        data, format_name=fmt, filter_name="none", passphrase=password
    ) as archive:
        for entry in archive:
            flag = encrypted(entry._entry_p)
            require(flag == 0 or (flag == 1 and password))
            remaining_entries -= 1
            require(remaining_entries >= 0)
            require(entry.pathname and entry.pathname.casefold() not in seen)
            seen.add(entry.pathname.casefold())
            require(not entry.linkpath and (entry.isfile or entry.isdir))
            if entry.isdir:
                continue
            require(isinstance(entry.size, int) and entry.size >= 0)
            declared_bytes += entry.size
            require(declared_bytes <= budget.left)
            require(declared_bytes <= max(1, len(data)) * 100)
    require(seen)


def check_xml(data):
    root = fromstring(data, forbid_dtd=True)
    for node in root.iter():
        tag = node.tag.split("}")[-1].lower()
        require(
            tag
            not in {
                "script",
                "scripts",
                "object",
                "oleobject",
                "applet",
                "dde",
                "ddelink",
                "externalreference",
                "altchunk",
                "event-listeners",
            }
        )
        for attr, value in node.attrib.items():
            name = attr.split("}")[-1].lower()
            if name == "formula":
                require(
                    not re.search(r"DDE|WEBSERVICE|HYPERLINK|EXEC|\||://", value, re.I)
                )
            if name == "targetmode":
                require(value.lower() != "external")
            if name in ("href", "target"):
                require(not re.match(r"^(?:[a-z]+:|//|\\)", value.strip(), re.I))
        if tag in ("instrtext", "f", "fldsimple"):
            require(
                not re.search(
                    r"DDE|INCLUDETEXT|INCLUDEPICTURE|WEBSERVICE|HYPERLINK|EXEC\s*\(|\|",
                    str(node.attrib) + (node.text or ""),
                    re.I,
                )
            )
    return root


def package(data, ext, budget):
    seen = set()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        require(
            z.infolist()
            and len(z.infolist()) <= budget.entries
            and sum(x.file_size for x in z.infolist()) <= budget.left
        )
        for entry in z.infolist():
            name = entry.filename
            require(name == entry.orig_filename)
            budget.member(name, seen)
            require(
                not entry.flag_bits & 1 and not stat.S_ISLNK(entry.external_attr >> 16)
            )
            if entry.is_dir():
                continue
            require(entry.file_size <= budget.left)
            with z.open(entry) as stream:
                raw = budget.consume(
                    iter(lambda: stream.read(65536), b""), entry.compress_size
                )
            low = name.lower()
            require(
                not any(
                    x in low
                    for x in (
                        "vbaproject",
                        "macrosheets",
                        "activex",
                        "embeddings/",
                        "externallinks/",
                        "scripts/",
                        "basic/",
                    )
                )
            )
            if low.endswith((".xml", ".rels")):
                root = check_xml(raw)
                require(
                    not re.search(
                        rb"macroenabled|vbaProject|encryption-data", raw, re.I
                    )
                )
                if ext in OFFICE and name == "[Content_Types].xml":
                    require(
                        any(
                            n.get("PartName") == "/" + OFFICE[ext]
                            and n.get("ContentType", "").endswith(".main+xml")
                            for n in root
                        )
                    )
                if ext in OFFICE and name == "_rels/.rels":
                    require(
                        any(
                            n.get("Target", "").lstrip("/") == OFFICE[ext]
                            and n.get("Type", "").endswith("/officeDocument")
                            for n in root
                        )
                    )
                if ext in ODF and name == "content.xml":
                    ns = "{urn:oasis:names:tc:opendocument:xmlns:office:1.0}"
                    require(
                        root.tag == ns + "document-content"
                        and root.find(ns + "body/" + ns + ODF[ext]) is not None
                    )
                if name == OFFICE.get(ext):
                    namespace = {
                        "docx": "wordprocessingml",
                        "xlsx": "spreadsheetml",
                        "pptx": "presentationml",
                    }[ext]
                    require(
                        root.tag.startswith(
                            "{http://schemas.openxmlformats.org/"
                            + namespace
                            + "/2006/main}"
                        )
                    )
                    require(
                        root.tag.split("}")[-1]
                        == {
                            "docx": "document",
                            "pptx": "presentation",
                            "xlsx": "workbook",
                        }[ext]
                    )
            elif ext == "pptx" and low == "ppt/printersettings/printersettings1.bin":
                # Exact inert default printer resource shipped by python-pptx 1.0.2.
                require(
                    hashlib.sha256(raw).hexdigest()
                    == "d7768f87e07d29634782e448ece1cddd05a52b9499254222b1190bc8f6dc579e"
                )
            elif low == "mimetype" and ext in ODF:
                require(
                    raw == ("application/vnd.oasis.opendocument." + ODF[ext]).encode()
                )
            else:
                require(low.endswith((".png", ".jpeg", ".jpg", ".gif", ".webp")))
                validate(raw, low.rsplit(".", 1)[-1], budget)
        if ext in OFFICE:
            require(
                {OFFICE[ext], "[Content_Types].xml", "_rels/.rels"} <= set(z.namelist())
            )
        else:
            require(
                {"mimetype", "content.xml", "META-INF/manifest.xml"}
                <= set(z.namelist())
            )


def validate(data, ext, budget=None, depth=0):
    if budget is None:
        budget = Budget()
        budget.left = min(LIMIT, len(data) * 100)
    require(data and depth <= 3 and not data.startswith((b"MZ", b"\x7fELF")))
    if ext in ("jpg", "jpeg", "gif", "png", "webp"):
        from PIL import Image

        with Image.open(io.BytesIO(data)) as image:
            require(
                image.format == ("JPEG" if ext == "jpg" else ext.upper())
                and image.width * image.height <= 25000000
            )
            image.verify()
        with Image.open(io.BytesIO(data)) as image:
            require(
                getattr(image, "n_frames", 1) * image.width * image.height <= 50000000
            )
            for frame in range(getattr(image, "n_frames", 1)):
                image.seek(frame)
                image.load()
    elif ext in OFFICE or ext in ODF:
        package(data, ext, budget)
    elif ext == "pdf":
        with pikepdf.open(io.BytesIO(data), attempt_recovery=False) as pdf:
            require(not pdf.is_encrypted and len(pdf.pages) > 0)
            for obj in pdf.objects:
                if isinstance(obj, (pikepdf.Dictionary, pikepdf.Stream, pikepdf.Array)):
                    # Indirect targets are visited separately, including object streams.
                    require(
                        not re.search(
                            rb"/(?:JS|JavaScript|AA|OpenAction|Launch|EmbeddedFiles?|RichMedia|XFA|SubmitForm|GoToR|URI|ImportData|Rendition|Movie|Sound)\b",
                            obj.unparse(resolved=True),
                        )
                    )
    elif ext in ("doc", "xls", "ppt"):
        with olefile.OleFileIO(
            io.BytesIO(data), raise_defects=olefile.DEFECT_INCORRECT
        ) as ole:
            key = {
                "doc": "WordDocument",
                "xls": "Workbook",
                "ppt": "PowerPoint Document",
            }[ext]
            require(ole.exists(key))
            for path in ole.listdir():
                require(
                    not re.search(
                        "vba|macros|objectpool|ole10native|encrypted|activex|package",
                        "/".join(path),
                        re.I,
                    )
                )
            raw = ole.openstream(key).read()
            if ext == "doc":
                require(
                    raw[:2] == b"\xec\xa5"
                    and not int.from_bytes(raw[10:12], "little") & 0x8100
                )
            if ext == "xls":
                require(raw[:2] == b"\x09\x08")
            if ext == "ppt":
                from oletools.ppt_parser import PptParser

                parser = PptParser(ole, fast_fail=True)
                parser.parse_current_user()
                require(not parser.current_user_atom.is_encrypted())
        vba = VBA_Parser("file." + ext, data=data, relaxed=False)
        try:
            require(not vba.detect_vba_macros() and not vba.detect_xlm_macros())
        finally:
            vba.close()
        import oletools.msodde as dde
        from oletools.crypto import is_encrypted

        with tempfile.NamedTemporaryFile(suffix="." + ext) as f:
            f.write(data)
            f.flush()
            require(not is_encrypted(f.name))
            if ext == "xls":
                import xlrd

                book = xlrd.open_workbook(file_contents=data, on_demand=False)
                require(book.nsheets)
                # Parse BIFF8 record boundaries, accepting zero alignment padding.
                pos = 0
                while pos < len(raw):
                    if raw[pos : pos + 4] == bytes(4) or len(raw) - pos < 4:
                        require(not any(raw[pos:]))
                        break
                    kind, size = struct.unpack_from("<HH", raw, pos)
                    pos += 4
                    require(pos + size <= len(raw))
                    require(kind not in (0x002F, 0x00D3, 0x01B8, 0x0023, 0x005D))
                    if kind == 0x01AE:
                        require(size == 4 and raw[pos + 2 : pos + 4] == b"\x01\x04")
                    if kind == 0x0085:
                        require(size >= 6 and raw[pos + 5] in (0, 2))
                    pos += size
            else:
                if ext == "doc":
                    with olefile.OleFileIO(io.BytesIO(data)) as doc:
                        require(not dde.process_doc(doc))
                else:
                    # Reject embedded objects, VBA and interactive actions in PPT records.
                    def records(start, end, level):
                        require(level <= 32)
                        while start < end:
                            flags, kind, size = struct.unpack_from("<HHI", raw, start)
                            start += 8
                            require(
                                start + size <= end
                                and kind
                                not in (
                                    0x1011,
                                    0x040F,
                                    0x03FF,
                                    0x0FF2,
                                    0x0FF3,
                                    0x0FBA,
                                    0x0FBB,
                                )
                            )
                            if flags & 15 == 15:
                                records(start, start + size, level + 1)
                            start += size

                    records(0, len(raw), 0)
                binary = "antiword" if ext == "doc" else "catppt"
                if not shutil.which(binary):
                    raise RuntimeError("missing legacy parser")
                require(
                    subprocess.run(
                        [binary, f.name],
                        timeout=4,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    ).returncode
                    == 0
                )
    elif ext == "rtf":
        require(data.startswith(b"{\\rtf") and data.rstrip().endswith(b"}"))
        parser = RtfObjParser(data)
        parser.parse()
        require(
            not parser.objects
            and not re.search(
                rb"\\(?:object|field|objdata|includepicture|datastore|bin|html)",
                data,
                re.I,
            )
        )
    elif ext in ("csv", "txt"):
        text = data.decode("utf-8-sig")
        require(
            not re.search(
                r"[\x00-\x08\x0b\x0c\x0e-\x1f]|<\s*(script|html|svg|iframe)|^#!",
                text,
                re.I,
            )
        )
        if ext == "csv":
            dialect = csv.Sniffer().sniff(text[:8192], delimiters=",;\t")
            width = None
            for row in csv.reader(io.StringIO(text), dialect, strict=True):
                if not row:
                    continue
                width = width or len(row)
                require(len(row) == width and width > 1)
                require(
                    not any(
                        v.lstrip().startswith(("=", "+", "@", "-"))
                        and not re.fullmatch(r"[+-]?[0-9]+(?:[.][0-9]+)?", v.strip())
                        for v in row
                    )
                )
            require(width)
    elif ext in ("gz", "bz2", "xz", "tar.gz"):
        opener = {
            "gz": gzip.GzipFile,
            "tar.gz": gzip.GzipFile,
            "bz2": bz2.BZ2File,
            "xz": lzma.LZMAFile,
        }[ext]
        src = io.BytesIO(data)
        with opener(fileobj=src) if ext.endswith("gz") else opener(src) as f:
            raw = budget.consume(iter(lambda: f.read(65536), b""), len(data))
        validate(
            raw,
            "tar" if ext == "tar.gz" or raw[257:262] == b"ustar" else "txt",
            budget,
            depth + 1,
        )
    elif ext in ARCHIVE:
        seen = set()
        if ext == "rar":
            require(data.startswith((b"Rar!\x1a\x07\x00", b"Rar!\x1a\x07\x01\x00")))
        fmt = {"7z": "7zip", "rar": "all", "zip": "zip", "tar": "tar"}[ext]
        # Only the outer archive may use the sender's transient credential.
        password = budget.password if depth == 0 else None
        if ext == "zip":
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                require(
                    len(z.infolist()) <= budget.entries
                    and sum(x.file_size for x in z.infolist()) <= budget.left
                )
                for x in z.infolist():
                    require(
                        x.file_size <= max(1, x.compress_size) * 100
                        and x.filename == x.orig_filename
                    )
                    require(not x.flag_bits & 1 or password)
        else:
            preflight_archive_metadata(data, fmt, password, budget)
        with libarchive.memory_reader(
            data, format_name=fmt, filter_name="none", passphrase=password
        ) as archive:
            for entry in archive:
                flag = encrypted(entry._entry_p)
                require(flag == 0 or (flag == 1 and password))
                if flag:
                    budget.decrypted = True
                require(entry.size is None or 0 <= entry.size <= budget.left)
                budget.member(entry.pathname, seen)
                require(not entry.linkpath and (entry.isfile or entry.isdir))
                if entry.isdir:
                    continue
                raw = budget.consume(entry.get_blocks(), len(data))
                name = entry.pathname.lower()
                if password:
                    require(
                        "." in name
                        and re.fullmatch("[a-z0-9]{1,5}", name.split(".")[-1])
                    )
                    budget.output.writestr(
                        str(budget.entries) + "." + name.split(".")[-1], raw
                    )
                validate(
                    raw,
                    "tar.gz" if name.endswith(".tar.gz") else name.split(".")[-1],
                    budget,
                    depth + 1,
                )
        require(seen)
    else:
        raise ValueError("unsupported member")


if __name__ == "__main__":
    try:
        if sys.argv[2:] == ["locked"]:
            size = sys.stdin.buffer.read(1)[0]
            key = sys.stdin.buffer.read(size)
            data = sys.stdin.buffer.read(52428801)
            require(key and b"\0" not in key and sys.argv[1] in ("zip", "rar", "7z"))
            budget = Budget()
            budget.left = min(49 * 1024**2, len(data) * 100)
            budget.password = key
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as out:
                budget.output = out
                validate(data, sys.argv[1], budget)
            require(
                budget.decrypted and out.namelist() and len(buf.getbuffer()) <= 52428800
            )
            sys.stdout.buffer.write(buf.getvalue())
        else:
            validate(sys.stdin.buffer.read(52428801), sys.argv[1])
    except (ImportError, RuntimeError, subprocess.TimeoutExpired):
        sys.exit(2)
    except Exception:
        sys.exit(42)
