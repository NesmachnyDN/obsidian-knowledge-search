"""Shared, bounded source-only evidence and XML admission for practical adapters."""

from dataclasses import dataclass, field
from xml.etree import ElementTree as ET

from engine.document import NativeAnchor, ParsedBlock

# Source admission is bounded separately from the XML/archive/item limits
# below.  Practical adapters never inherit an unbounded corpus-wide read.
MAX_XML_BYTES = 16 * 1024 * 1024
MAX_XML_DEPTH = 64
MAX_XML_NODES = 65536
MAX_BLOCKS = 32768
MAX_FIELD = 65536
MAX_TEXT_BYTES = 8 * 1024 * 1024
MAX_ROWS = 8192
MAX_COLUMNS = 256


class FormatError(ValueError):
    """Malformed, unsupported or out-of-bound source structure."""


class BoundedTree(ET.TreeBuilder):
    """Reject DTDs at parser level, including non-UTF-8 XML encodings."""

    def __init__(self, *, max_nodes: int = MAX_XML_NODES, max_depth: int = MAX_XML_DEPTH) -> None:
        super().__init__()
        self.depth = 0
        self.nodes = 0
        self.max_nodes = max_nodes
        self.max_depth = max_depth

    def start(self, tag: str, attrs: dict[str, str]) -> ET.Element:
        self.depth += 1
        self.nodes += 1
        if self.depth > self.max_depth or self.nodes > self.max_nodes:
            raise FormatError("XML structure bound")
        return super().start(tag, attrs)

    def end(self, tag: str) -> ET.Element:
        self.depth -= 1
        return super().end(tag)

    def doctype(self, name: str, pubid: str | None, system: str | None) -> None:
        raise FormatError("DTD refused")


def xml(
    data: bytes, *, max_nodes: int = MAX_XML_NODES, max_depth: int = MAX_XML_DEPTH
) -> ET.Element:
    if len(data) > MAX_XML_BYTES:
        raise FormatError("XML byte bound")
    if not 1 <= max_nodes <= 262144 or not 1 <= max_depth <= MAX_XML_DEPTH:
        raise FormatError("invalid XML bounds")
    return ET.fromstring(
        data, parser=ET.XMLParser(target=BoundedTree(max_nodes=max_nodes, max_depth=max_depth))
    )


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def namespace(tag: str) -> str:
    return tag[1:].partition("}")[0] if tag.startswith("{") else ""


@dataclass
class Evidence:
    """One authored field/item per block; block order is independent of locator."""

    path: str
    digest: str
    blocks: list[ParsedBlock] = field(default_factory=list)
    diagnostics: set[str] = field(default_factory=set)
    _refs: set[str] = field(default_factory=set)
    _bytes: int = 0

    def add(
        self,
        kind: str,
        text: str,
        ref: str,
        *,
        headings: tuple[str, ...] = (),
        row: int | None = None,
        layer: str = "body",
        representation: str = "native-text",
    ) -> None:
        if not text:
            return
        size = len(text.encode("utf-8"))
        if (
            len(self.blocks) >= MAX_BLOCKS
            or size > MAX_FIELD
            or "\x00" in text
            or not ref
            or len(ref.encode("utf-8")) > 512
            or "\x00" in ref
            or len(headings) > 64
            or any(len(h.encode("utf-8")) > 4096 or "\x00" in h for h in headings)
            or ref in self._refs
        ):
            raise FormatError("invalid or out-of-bound evidence item")
        self._bytes += (
            size + len(ref.encode("utf-8")) + sum(len(h.encode("utf-8")) for h in headings)
        )
        if self._bytes > MAX_TEXT_BYTES:
            raise FormatError("extracted evidence byte bound")
        self._refs.add(ref)
        self.blocks.append(
            ParsedBlock(
                self.path,
                self.digest,
                len(self.blocks),
                kind,
                text,
                None,
                headings,
                row=row,
                native=NativeAnchor(ref, layer, representation, original_text=text),
            )
        )

    def partial(self, reason: str) -> None:
        self.diagnostics.add(reason)
