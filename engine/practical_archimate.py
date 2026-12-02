"""Authored ArchiMate fields only: no inferred relationships or inherited Properties."""

import re
from urllib.parse import quote
from xml.etree import ElementTree as ET

from engine.practical_common import Evidence, FormatError, local_name, namespace, xml

ARCHI = "http://www.archimatetool.com/archimate"
EXCHANGE = frozenset(f"http://www.opengroup.org/xsd/archimate/{v}/" for v in ("3.0", "3.1", "3.2"))
XSI_TYPE = "{http://www.w3.org/2001/XMLSchema-instance}type"
OBJECTS = frozenset(
    {
        "model",
        "ArchimateModel",
        "folder",
        "element",
        "relationship",
        "view",
        "propertyDefinition",
        "item",
        "node",
        "connection",
        "child",
        "sourceConnection",
    }
)
FIELD_NAMES = ("name", "documentation", "label", "content", "text", "value")
ATTRIBUTES = (
    "name",
    "documentation",
    "label",
    "type",
    "source",
    "target",
    "identifierRef",
    "archimateElement",
    "archimateRelationship",
    "elementRef",
    "relationshipRef",
    "version",
    "content",
    "text",
    "value",
)
WRAPPERS = frozenset(
    {
        "elements",
        "relationships",
        "views",
        "diagrams",
        "organizations",
        "organization",
        "propertyDefinitions",
        "properties",
    }
)


def _direct_text(node: ET.Element, evidence: Evidence) -> str:
    if len(node):
        evidence.partial("unsupported-nested-model-text")
    return "".join(node.itertext())


def _properties(node: ET.Element, allowed: set[str], evidence: Evidence) -> list[ET.Element]:
    # Never traverse descendants of another model object.
    result = []
    for child in node:
        name = local_name(child.tag)
        if name == "property" and namespace(child.tag) in allowed:
            result.append(child)
        elif name == "properties" and namespace(child.tag) in allowed:
            for prop in child:
                if local_name(prop.tag) == "property" and namespace(prop.tag) in allowed:
                    result.append(prop)
                else:
                    evidence.partial("unsupported-property-content")
    return result


def _object_fields(
    node: ET.Element,
    ref: str,
    identity: str | None,
    evidence: Evidence,
    definitions: dict[str, str],
    allowed: set[str],
) -> None:
    label = node.get("name") or next(
        (c.text or "" for c in node if local_name(c.tag) == "name" and namespace(c.tag) in allowed),
        "",
    )
    headings = (label,) if label else ()
    if identity:
        evidence.add(
            "identifier", identity, ref + "/id", headings=headings, representation="native-field"
        )
    for name in ATTRIBUTES:
        value = node.get(name)
        if value is not None:
            evidence.add(
                name, value, ref + "/@" + name, headings=headings, representation="native-field"
            )
    authored_type = node.get(XSI_TYPE)
    if authored_type:
        evidence.add(
            "type",
            authored_type,
            ref + "/@xsi:type",
            headings=headings,
            representation="native-field",
        )
    for index, child in enumerate(node, 1):
        name = local_name(child.tag)
        if name in FIELD_NAMES and namespace(child.tag) in allowed:
            evidence.add(
                name,
                _direct_text(child, evidence),
                f"{ref}/{name}:{index}",
                headings=headings,
                representation="native-field",
            )
    for index, prop in enumerate(_properties(node, allowed, evidence), 1):
        key = prop.get("key")
        definition = prop.get("propertyDefinitionRef")
        if not (key or definition):
            raise FormatError("property identity missing")
        prop_ref = f"{ref}/property:{index}"
        prop_label = key or definitions.get(definition or "", "") or definition or ""
        prop_headings = (*headings, prop_label)
        if key:
            evidence.add(
                "property-key",
                key,
                prop_ref + "/key",
                headings=headings,
                representation="native-field",
            )
        if definition:
            if definition not in definitions:
                evidence.partial("unresolved-property-definition")
            evidence.add(
                "property-definition-ref",
                definition,
                prop_ref + "/definition",
                headings=headings,
                representation="native-field",
            )
        if "value" in prop.attrib:
            evidence.add(
                "property-value",
                prop.attrib["value"],
                prop_ref + "/@value",
                headings=prop_headings,
                representation="native-field",
            )
        for value_index, value in enumerate(prop, 1):
            if local_name(value.tag) != "value" or namespace(value.tag) not in allowed:
                evidence.partial("unsupported-property-content")
                continue
            evidence.add(
                "property-value",
                _direct_text(value, evidence),
                f"{prop_ref}/value:{value_index}",
                headings=prop_headings,
                representation="native-field",
            )


def archimate(data: bytes, evidence: Evidence) -> None:
    root = xml(data)
    ns = namespace(root.tag)
    native = ns == ARCHI and local_name(root.tag) in ("model", "ArchimateModel")
    if not native and not (ns in EXCHANGE and local_name(root.tag) == "model"):
        raise FormatError("unsupported ArchiMate dialect")
    if native:
        version = root.get("version")
        if version is None:
            evidence.partial("native-model-version-unspecified")
        elif not re.fullmatch(r"[45](?:\.\d+){1,2}", version):
            raise FormatError("unsupported native model version")
    allowed = {ARCHI, ""} if native else {ns}
    definitions = {}
    for node in root.iter():
        if local_name(node.tag) == "propertyDefinition" and namespace(node.tag) in allowed:
            key = node.get("identifier") or node.get("id")
            if not key or key in definitions:
                raise FormatError("invalid property definition identity")
            definitions[key] = node.get("name") or next(
                (
                    child.text or ""
                    for child in node
                    if local_name(child.tag) == "name" and namespace(child.tag) in allowed
                ),
                "",
            )

    ids: set[str] = set()
    endpoint_refs: set[str] = set()

    def visit(node: ET.Element, position: str) -> None:
        name = local_name(node.tag)
        if namespace(node.tag) not in allowed:
            evidence.partial("unsupported-model-namespace")
            return
        if name in OBJECTS:
            identity = node.get("id") if native else node.get("identifier")
            if identity:
                if identity in ids:
                    raise FormatError("duplicate model identity")
                ids.add(identity)
            elif name in ("element", "relationship", "view", "propertyDefinition"):
                raise FormatError("missing model identity")
            # Organization items may be positional rather than identified.
            ref = "id:" + quote(identity, safe="") if identity else "path:" + position
            _object_fields(node, ref, identity, evidence, definitions, allowed)
            endpoint_refs.update(node.get(key, "") for key in ("source", "target") if node.get(key))
        elif name not in WRAPPERS:
            evidence.partial("unsupported-model-structure")
            return
        for index, child in enumerate(node, 1):
            child_name = local_name(child.tag)
            if name in OBJECTS and child_name in (*FIELD_NAMES, "property", "properties"):
                if namespace(child.tag) not in allowed:
                    evidence.partial("unsupported-model-namespace")
                continue  # consumed only by the owning object
            visit(child, f"{position}/{child_name}:{index}")

    visit(root, local_name(root.tag) + ":1")
    if endpoint_refs - ids:
        evidence.partial("unresolved-authored-endpoint")
