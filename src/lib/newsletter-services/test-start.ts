// Warns once, when the server starts, about test-only newsletter addresses under NODE_ENV=production (issue #276).
// Imported by the server entry (see the "backup-start" plugin in astro.config.mjs); reads the environment and nothing else.
const TEST_VARS = [
  'NEWSLETTER_MAILCHIMP_API_URL', 'NEWSLETTER_CONSTANTCONTACT_API_URL', 'NEWSLETTER_CONSTANTCONTACT_AUTH_URL', 'NEWSLETTER_CONSTANTCONTACT_TOKEN_URL',
  'NEWSLETTER_BREVO_API_URL', 'NEWSLETTER_KIT_API_URL', 'NEWSLETTER_RESEND_API_URL',
];
const used = TEST_VARS.filter((name) => process.env[name]?.trim());
if (process.env.NODE_ENV === 'production' && (used.length || process.env.NEWSLETTER_TEST_ENDPOINTS === '1')) {
  console.warn(
    process.env.NEWSLETTER_TEST_ENDPOINTS !== '1'
      ? `[newsletter] WARNING: ${used.join(', ')} set under NODE_ENV=production and ignored (test-only settings). Unset on a real site.`
      : used.length
        ? `[newsletter] WARNING: ${used.join(', ')} set with NEWSLETTER_TEST_ENDPOINTS=1 under NODE_ENV=production, so keys and drafts go to a test address. For tests only; unset on a real site.`
        : '[newsletter] WARNING: NEWSLETTER_TEST_ENDPOINTS=1 is set under NODE_ENV=production. For tests only; unset on a real site.',
  );
}
