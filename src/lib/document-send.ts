// The headers a PDF is sent with (issue #310): the right type, never sniffed, sandboxed so nothing in it runs on the
// site's address, and a plain ASCII file name.
export const documentHeaders = (name: string, download: boolean): Record<string, string> => ({
  'Content-Type': 'application/pdf',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${name.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120) || 'document'}.pdf"`,
});
