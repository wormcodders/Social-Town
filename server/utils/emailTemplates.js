/**
 * Reusable, provider-agnostic transactional email templates (HTML + plain text).
 * Zero provider-specific markup so switching email API providers never requires
 * rewriting copy or layout.
 */

const BRAND_COLOR = '#e74c3c';
const BRAND_COLOR_DARK = '#c0392b';

/**
 * Escape untrusted text for safe insertion into HTML email bodies.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Allow only http:// or https:// URLs in email CTA links.
 */
function sanitizeEmailUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch (_) {}
  return '';
}

/**
 * Clean single-line text for email subjects (strips CR/LF to prevent header injection).
 */
function sanitizeSubject(value) {
  return String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 180);
}

/**
 * Shared table-based responsive HTML email wrapper compatible across major mail clients.
 */
function renderEmailLayout({
  appName = 'MediaShare',
  preheader = '',
  heading = '',
  bodyHtml = '',
  ctaLabel = '',
  ctaUrl = '',
  fallbackUrl = '',
  footerNote = '',
}) {
  const safeAppName = escapeHtml(appName);
  const safePreheader = escapeHtml(preheader);
  const safeHeading = escapeHtml(heading);
  const safeCtaUrl = sanitizeEmailUrl(ctaUrl);
  const safeFallbackUrl = sanitizeEmailUrl(fallbackUrl);
  const safeCtaLabel = escapeHtml(ctaLabel);
  const year = new Date().getFullYear();

  const preheaderBlock = safePreheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>`
    : '';

  const ctaBlock = safeCtaUrl && safeCtaLabel
    ? `
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:28px 0 20px;">
        <tr>
          <td style="border-radius:6px;background-color:${BRAND_COLOR};">
            <a href="${escapeHtml(safeCtaUrl)}" target="_blank" rel="noopener noreferrer"
               style="display:inline-block;padding:13px 26px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:15px;font-weight:700;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:6px;border:1px solid ${BRAND_COLOR_DARK};">
              ${safeCtaLabel}
            </a>
          </td>
        </tr>
      </table>`
    : '';

  const fallbackBlock = safeFallbackUrl
    ? `
      <p style="margin:18px 0 0;font-size:13px;line-height:1.5;color:#666666;">
        If the button above does not work, copy and paste this link into your browser:
      </p>
      <p style="margin:6px 0 0;font-size:12px;line-height:1.5;word-break:break-all;color:${BRAND_COLOR};">
        <a href="${escapeHtml(safeFallbackUrl)}" style="color:${BRAND_COLOR};text-decoration:underline;">${escapeHtml(safeFallbackUrl)}</a>
      </p>`
    : '';

  const noteBlock = footerNote
    ? `<p style="margin:22px 0 0;padding-top:16px;border-top:1px solid #eeeeee;font-size:13px;line-height:1.5;color:#666666;">${escapeHtml(footerNote)}</p>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeHeading || safeAppName}</title>
</head>
<body style="margin:0;padding:0;background-color:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#2b2b2b;">
  ${preheaderBlock}
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f5f5f5;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e0e0e0;border-radius:8px;overflow:hidden;">
          <tr>
            <td style="padding:24px 32px;border-bottom:1px solid #eeeeee;">
              <span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:6px;background-color:${BRAND_COLOR};color:#ffffff;font-size:14px;font-weight:700;vertical-align:middle;margin-right:8px;">&#10022;</span>
              <span style="font-size:18px;font-weight:700;color:#2b2b2b;vertical-align:middle;">${safeAppName}</span>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:700;color:#2b2b2b;">${safeHeading}</h1>
              ${bodyHtml}
              ${ctaBlock}
              ${fallbackBlock}
              ${noteBlock}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px;background-color:#fafafa;border-top:1px solid #eeeeee;font-size:12px;line-height:1.5;color:#999999;">
              &copy; ${year} ${safeAppName}. This is an automated account email; please do not reply directly.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Welcome email sent right after user sign-up.
 */
function buildWelcomeEmail({ username = 'there', appName = 'MediaShare', dashboardUrl = '' } = {}) {
  const safeName = escapeHtml(username);
  const safeApp = escapeHtml(appName);
  const cleanDashboardUrl = sanitizeEmailUrl(dashboardUrl);

  const subject = sanitizeSubject(`Welcome to ${appName}, ${username}!`);

  const textLines = [
    `Hi ${username},`,
    '',
    `Welcome to ${appName}! Your account has been created and is ready to use.`,
    '',
    cleanDashboardUrl ? `Open your dashboard: ${cleanDashboardUrl}` : '',
    '',
    'If you did not create this account, please contact support or ignore this message.',
    '',
    `— The ${appName} Team`,
  ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#2b2b2b;">Hi ${safeName},</p>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#2b2b2b;">
      Welcome to <strong>${safeApp}</strong>! Your account has been created and you are all set to explore, create profiles, like, comment, and share media.
    </p>`;

  const htmlPart = renderEmailLayout({
    appName,
    preheader: `Your ${appName} account is ready.`,
    heading: `Welcome to ${appName}!`,
    bodyHtml,
    ctaLabel: cleanDashboardUrl ? 'Go to Dashboard' : '',
    ctaUrl: cleanDashboardUrl,
    fallbackUrl: cleanDashboardUrl,
    footerNote: 'If you did not create this account, you can safely ignore this email.',
  });

  return {
    subject,
    textPart: textLines.join('\n').trim(),
    htmlPart,
  };
}

/**
 * Password reset email containing a single-use, time-limited link.
 */
function buildPasswordResetEmail({
  username = 'there',
  appName = 'MediaShare',
  resetUrl = '',
  ttlMinutes = 30,
} = {}) {
  const safeName = escapeHtml(username);
  const safeApp = escapeHtml(appName);
  const cleanResetUrl = sanitizeEmailUrl(resetUrl);
  const minutes = Math.max(1, parseInt(ttlMinutes, 10) || 30);

  const subject = sanitizeSubject(`Reset your ${appName} password`);

  const textLines = [
    `Hi ${username},`,
    '',
    `We received a request to reset the password for your ${appName} account.`,
    '',
    cleanResetUrl ? `Reset your password: ${cleanResetUrl}` : '',
    '',
    `This link will expire in ${minutes} minutes and can only be used once.`,
    '',
    'If you did not request a password reset, you can safely ignore this email — your password will remain unchanged.',
    '',
    `— The ${appName} Team`,
  ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#2b2b2b;">Hi ${safeName},</p>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#2b2b2b;">
      We received a request to reset the password for your <strong>${safeApp}</strong> account. Click the button below to choose a new password.
    </p>
    <p style="margin:0 0 6px;font-size:14px;line-height:1.6;color:#666666;">
      This link expires in <strong>${minutes} minutes</strong> and can only be used once.
    </p>`;

  const htmlPart = renderEmailLayout({
    appName,
    preheader: `Reset your ${appName} password (link expires in ${minutes} minutes).`,
    heading: 'Reset your password',
    bodyHtml,
    ctaLabel: 'Reset Password',
    ctaUrl: cleanResetUrl,
    fallbackUrl: cleanResetUrl,
    footerNote: 'If you did not request a password reset, you can safely ignore this email. Your password will not be changed.',
  });

  return {
    subject,
    textPart: textLines.join('\n').trim(),
    htmlPart,
  };
}

/**
 * Security confirmation email sent after a successful password reset.
 */
function buildPasswordChangedEmail({ username = 'there', appName = 'MediaShare', loginUrl = '' } = {}) {
  const safeName = escapeHtml(username);
  const safeApp = escapeHtml(appName);
  const cleanLoginUrl = sanitizeEmailUrl(loginUrl);

  const subject = sanitizeSubject(`Your ${appName} password was changed`);

  const textLines = [
    `Hi ${username},`,
    '',
    `This is a confirmation that the password for your ${appName} account was just changed.`,
    '',
    cleanLoginUrl ? `Sign in: ${cleanLoginUrl}` : '',
    '',
    'If you did not make this change, please reset your password immediately and contact support.',
    '',
    `— The ${appName} Team`,
  ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#2b2b2b;">Hi ${safeName},</p>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#2b2b2b;">
      This is a quick confirmation that the password for your <strong>${safeApp}</strong> account was just updated.
    </p>`;

  const htmlPart = renderEmailLayout({
    appName,
    preheader: `Your ${appName} password was successfully updated.`,
    heading: 'Password updated',
    bodyHtml,
    ctaLabel: cleanLoginUrl ? 'Sign In' : '',
    ctaUrl: cleanLoginUrl,
    fallbackUrl: cleanLoginUrl,
    footerNote: 'If you did not make this change, reset your password right away and contact support.',
  });

  return {
    subject,
    textPart: textLines.join('\n').trim(),
    htmlPart,
  };
}

module.exports = {
  escapeHtml,
  sanitizeEmailUrl,
  sanitizeSubject,
  renderEmailLayout,
  buildWelcomeEmail,
  buildPasswordResetEmail,
  buildPasswordChangedEmail,
};
