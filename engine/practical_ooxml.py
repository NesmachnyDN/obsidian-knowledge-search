"""Bounded read-only OPC package admission shared by XLSX and PPTX."""

from dataclasses import dataclass
from io import BytesIO
from pathlib import PurePosixPath
import stat
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from engine.practical_common import FormatError, MAX_XML_DEPTH, MAX_XML_NODES, xml

MAX_ENTRIES = 1024
MAX_EXPANDED = 128 * 1024 * 1024
MAX_RATIO = 200
CONTENT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
PACKAGE_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
OFFICE_REL_NS = (
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "http://purl.oclc.org/ooxml/officeDocument/relationships",
)


def tag(ns: str, name: str) -> str:
    return f"{{{ns}}}{name}"


def relationship_id(node: ET.Element) -> str:
    values = [node.get(tag(ns, "id")) for ns in OFFICE_REL_NS if tag(ns, "id") in node.attrib]
    if len(values) != 1 or not values[0]:
        raise FormatError("missing or ambiguous relationship identity")
    return values[0]


def _name(value: str) -> str:
    if (
        not value
        or value.startswith("/")
        or any(c in value for c in ("\\", ":", "%", "?", "#"))
        or any(ord(c) < 32 for c in value)
        or any(p in ("", ".", "..") for p in value.split("/"))
    ):
        raise FormatError("unsupported OPC part name")
    return value


def _read_parts(data: bytes) -> dict[str, bytes]:
    parts: dict[str, bytes] = {}
    names: set[str] = set()
    expanded = 0
    with ZipFile(BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > MAX_ENTRIES or sum(i.file_size for i in entries) > MAX_EXPANDED:
            raise FormatError("archive bound")
        for entry in entries:
            name = _name(entry.filename.rstrip("/") if entry.is_dir() else entry.filename)
            if (
                name.casefold() in names
                or entry.flag_bits & 1
                or entry.orig_filename != entry.filename
                or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG, stat.S_IFDIR)
                or entry.file_size > MAX_RATIO * entry.compress_size
            ):
                raise FormatError("unsafe archive entry")
            names.add(name.casefold())
            if entry.is_dir():
                if entry.file_size:
                    raise FormatError("invalid directory part")
                continue
            buffer = bytearray()
            with archive.open(entry) as stream:
                while chunk := stream.read(65536):
                    buffer.extend(chunk)
                    expanded += len(chunk)
                    if len(buffer) > entry.file_size or expanded > MAX_EXPANDED:
                        raise FormatError("actual archive expansion bound")
            if len(buffer) != entry.file_size:
                raise FormatError("archive size mismatch")
            parts[name] = bytes(buffer)
    return parts


def _target(owner: str, target: str) -> str:
    # OPC internal absolute targets are package-root-relative, never OS paths.
    if (
        not target
        or any(c in target for c in ("\\", ":", "%", "?", "#"))
        or any(ord(c) < 32 for c in target)
    ):
        raise FormatError("unsupported relationship target")
    pieces = [] if target.startswith("/") else list(PurePosixPath(owner).parent.parts)
    for component in target.removeprefix("/").split("/"):
        if component == "..":
            if not pieces:
                raise FormatError("relationship escapes package")
            pieces.pop()
        elif component not in ("", "."):
            pieces.append(component)
        else:
            raise FormatError("noncanonical relationship target")
    return _name("/".join(pieces))


def _owner(rels: str) -> str:
    if rels == "_rels/.rels":
        return ""
    path = PurePosixPath(rels)
    if path.parent.name != "_rels" or not path.name.endswith(".rels"):
        raise FormatError("invalid relationship part")
    return str(path.parent.parent / path.name.removesuffix(".rels"))


@dataclass(frozen=True)
class Relationship:
    kind: str
    target: str

    def is_kind(self, name: str) -> bool:
        return self.kind in {f"{ns}/{name}" for ns in OFFICE_REL_NS}


class Package:
    """All admitted members are bounded in-memory bytes; no archive extraction."""

    def __init__(self, data: bytes, *, max_xml_nodes: int = MAX_XML_NODES) -> None:
        if not MAX_XML_NODES <= max_xml_nodes <= 262144:
            raise FormatError("invalid package XML bound")
        self.max_xml_nodes = max_xml_nodes
        self.parts = _read_parts(data)
        self.types = self._content_types()
        self.external_content = False
        self.relationships: dict[str, dict[str, Relationship]] = {}
        for part, raw in self.parts.items():
            lower = part.casefold()
            mime = self.types.get(part, "").casefold()
            if any(marker in lower for marker in ("vbaproject", "/activex/")) or any(
                marker in mime for marker in ("macroenabled", "vbaproject", "activex")
            ):
                raise FormatError("active package content")
            if (
                any(marker in lower for marker in ("customui/", "/externallinks/"))
                or "externallink" in mime
            ):
                self.external_content = True
            if part.endswith(".rels"):
                owner = _owner(part)
                if owner and owner not in self.parts:
                    raise FormatError("relationship owner missing")
                self.relationships[owner] = self._relationships(owner, raw)
            elif part.casefold().endswith(".xml"):
                self._xml(raw)  # Reject malformed/unsupported XML even in unselected parts.

    def _xml(self, raw: bytes) -> ET.Element:
        return xml(raw, max_nodes=self.max_xml_nodes, max_depth=MAX_XML_DEPTH)

    def _content_types(self) -> dict[str, str]:
        root = self._xml(self.parts["[Content_Types].xml"])
        if root.tag != tag(CONTENT_NS, "Types"):
            raise FormatError("invalid content type manifest")
        defaults: dict[str, str] = {}
        overrides: dict[str, str] = {}
        for child in root:
            mime = child.get("ContentType", "")
            if not mime:
                raise FormatError("missing part content type")
            if child.tag == tag(CONTENT_NS, "Default"):
                key = child.get("Extension", "").casefold()
                if not key or key in defaults:
                    raise FormatError("invalid content type default")
                defaults[key] = mime
            elif child.tag == tag(CONTENT_NS, "Override"):
                name = child.get("PartName", "")
                if not name.startswith("/"):
                    raise FormatError("invalid content type override")
                key = _name(name[1:])
                if key in overrides or key not in self.parts:
                    raise FormatError("invalid content type override")
                overrides[key] = mime
            else:
                raise FormatError("unsupported content type entry")
        result = {}
        for part in self.parts:
            if part == "[Content_Types].xml":
                continue
            mime = overrides.get(part) or defaults.get(part.rsplit(".", 1)[-1].casefold())
            if not mime:
                raise FormatError("untyped package part")
            result[part] = mime
        return result

    def _relationships(self, owner: str, raw: bytes) -> dict[str, Relationship]:
        root = self._xml(raw)
        if root.tag != tag(PACKAGE_REL_NS, "Relationships"):
            raise FormatError("invalid relationships root")
        result = {}
        identities: set[str] = set()
        for node in root:
            identity, kind = node.get("Id"), node.get("Type")
            if (
                node.tag != tag(PACKAGE_REL_NS, "Relationship")
                or not identity
                or not kind
                or identity in identities
            ):
                raise FormatError("invalid relationship")
            identities.add(identity)
            mode = node.get("TargetMode", "Internal")
            if mode == "External":
                self.external_content = True
                continue
            if mode != "Internal":
                raise FormatError("invalid relationship mode")
            target = _target(owner, node.get("Target", ""))
            if target not in self.parts:
                raise FormatError("missing relationship target")
            result[identity] = Relationship(kind, target)
        return result

    def main(self, content_type: str) -> str:
        target = self.unique("", "officeDocument", required=True)
        if target is None or self.types.get(target) != content_type:
            raise FormatError("unsupported main package part")
        return target

    def unique(self, owner: str, kind: str, *, required: bool = False) -> str | None:
        targets = [
            rel.target for rel in self.relationships.get(owner, {}).values() if rel.is_kind(kind)
        ]
        if len(targets) > 1 or required and not targets:
            raise FormatError("missing or ambiguous relationship")
        return targets[0] if targets else None

    def relationship(self, owner: str, identity: str) -> Relationship:
        return self.relationships[owner][identity]

    def root(
        self, part: str, namespaces: tuple[str, ...], local: str, content_type: str | None = None
    ) -> ET.Element:
        if content_type is not None and self.types.get(part) != content_type:
            raise FormatError("unexpected part content type")
        root = self._xml(self.parts[part])
        if root.tag not in {tag(ns, local) for ns in namespaces}:
            raise FormatError("unexpected package part root")
        return root

    def has_unrepresented_parts(self, prefixes: tuple[str, ...]) -> bool:
        return any(part.casefold().startswith(prefixes) for part in self.parts)
