/** Pure source-only format registry shared by inventory, cache and wire admission. */
export const ATTACHMENT_PROFILES = Object.freeze({
  pdf: 'docling-native-pdf-2.151.1',
  docx: 'docling-docx-2.151.1',
  xlsx: 'oks-xlsx-native-v1',
  pptx: 'oks-pptx-native-v1',
  archimate: 'oks-archimate-xml-v1',
  csv: 'oks-csv-native-v1',
  txt: 'oks-txt-native-v1',
} as const);
export const ATTACHMENT_SOURCE_BYTES = Object.freeze({
  pdf: 64 * 1024 * 1024,
  docx: 16 * 1024 * 1024,
  xlsx: 4 * 1024 * 1024,
  pptx: 64 * 1024 * 1024,
  archimate: 4 * 1024 * 1024,
  csv: 4 * 1024 * 1024,
  txt: 4 * 1024 * 1024,
} as const);

export type AttachmentFormat = keyof typeof ATTACHMENT_PROFILES;
// Recognized semantic profiles are not active routes. External Python requests
// continue to use ATTACHMENT_PROFILES until their own transport is extended.
export const TEXT_ENCODING_PROFILES = Object.freeze({
  txt: Object.freeze({ utf8: 'oks-txt-utf8-v2', cp1251: 'oks-txt-cp1251-v2' }),
  csv: Object.freeze({ utf8: 'oks-csv-utf8-v2', cp1251: 'oks-csv-cp1251-v2' }),
} as const);
export type TextFormat = keyof typeof TEXT_ENCODING_PROFILES;
export type TextEncoding = keyof (typeof TEXT_ENCODING_PROFILES)[TextFormat];
export type TextEncodingProfile = (typeof TEXT_ENCODING_PROFILES)[TextFormat][TextEncoding];
export type ExtractionProfile =
  (typeof ATTACHMENT_PROFILES)[AttachmentFormat] | TextEncodingProfile;
export type AttachmentRoute = Readonly<{
  sourceType: AttachmentFormat;
  profileId: ExtractionProfile;
}>;

export function attachmentFormat(path: string): AttachmentFormat | null {
  const suffix = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return path.includes('.') && Object.hasOwn(ATTACHMENT_PROFILES, suffix)
    ? (suffix as AttachmentFormat)
    : null;
}
export function attachmentSourceByteLimit(path: string): number | null {
  const format = attachmentFormat(path);
  return format ? ATTACHMENT_SOURCE_BYTES[format] : null;
}
export function profileSourceByteLimit(profile: unknown): number | null {
  const format = formatForProfile(profile);
  return format ? ATTACHMENT_SOURCE_BYTES[format] : null;
}
export function sourceOnlyRoute(path: string): AttachmentRoute | null {
  const sourceType = attachmentFormat(path);
  return sourceType ? { sourceType, profileId: ATTACHMENT_PROFILES[sourceType] } : null;
}
export function textProfileEncoding(profile: unknown): TextEncoding | null {
  for (const format of Object.values(TEXT_ENCODING_PROFILES)) {
    if (format.utf8 === profile) return 'utf8';
    if (format.cp1251 === profile) return 'cp1251';
  }
  return null;
}
export function formatForProfile(profile: unknown): AttachmentFormat | null {
  for (const format of Object.keys(TEXT_ENCODING_PROFILES) as TextFormat[]) {
    const policies = TEXT_ENCODING_PROFILES[format];
    if (policies.utf8 === profile || policies.cp1251 === profile) return format;
  }
  return (
    (Object.keys(ATTACHMENT_PROFILES) as AttachmentFormat[]).find(
      (format) => ATTACHMENT_PROFILES[format] === profile,
    ) ?? null
  );
}
export function isExtractionProfile(profile: unknown): profile is ExtractionProfile {
  return formatForProfile(profile) !== null;
}

/** Compatibility is an allowlist check, not authorization or route selection. */
export function profileMatchesFormat(path: string, profile: unknown): boolean {
  const format = attachmentFormat(path);
  return format !== null && format === formatForProfile(profile);
}
