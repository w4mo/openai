/** Escapes text for XML element content and attribute values. */
export function xmlEscape(s: string): string {
  return (
    s
      // Characters XML 1.0 forbids.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
  );
}

export const XML_DECL = '<?xml version="1.0" encoding="UTF-8"?>';
