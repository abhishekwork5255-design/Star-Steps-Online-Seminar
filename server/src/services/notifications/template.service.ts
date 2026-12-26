export type TemplateVariables = Record<string, string | number | undefined | null>;

export const escapeHtml = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** For plain text such as subjects. Use renderHtmlTemplate for HTML. */
export const renderTemplate = (
  template: string,
  variables: TemplateVariables
): string => {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => {
    const value = variables[key];
    return value === undefined || value === null ? "" : String(value);
  });
};

/** Keeps the template's own HTML, but inserts every value as text. */
export const renderHtmlTemplate = (
  template: string,
  variables: TemplateVariables
): string =>
  renderTemplate(
    template,
    Object.fromEntries(
      Object.entries(variables).map(([key, value]) => [key, escapeHtml(value)])
    )
  );

export const defaultEmailSubject =
  "Registration Confirmed - Star Steps";

export const defaultEmailTemplate = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f5f5f7;font-family:Arial,sans-serif;">
  <div style="max-width:600px;margin:30px auto;background:#ffffff;border-radius:12px;padding:30px;">
    <h2 style="color:#e83e8c;">Hello {{parentName}},</h2>

    <p>Thank you for registering with Star Steps!</p>

    <p>We have successfully registered <strong>{{studentName}}</strong>
    for our seminar.</p>

    <table style="width:100%;border-collapse:collapse;margin:20px 0;">
      <tr>
        <td style="padding:10px;border:1px solid #eee;"><strong>Student</strong></td>
        <td style="padding:10px;border:1px solid #eee;">{{studentName}}</td>
      </tr>
      <tr>
        <td style="padding:10px;border:1px solid #eee;"><strong>Age</strong></td>
        <td style="padding:10px;border:1px solid #eee;">{{age}}</td>
      </tr>
      <tr>
        <td style="padding:10px;border:1px solid #eee;"><strong>Grade</strong></td>
        <td style="padding:10px;border:1px solid #eee;">{{grade}}</td>
      </tr>
      <tr>
        <td style="padding:10px;border:1px solid #eee;"><strong>Seminar</strong></td>
        <td style="padding:10px;border:1px solid #eee;">{{seminarName}}</td>
      </tr>
      <tr>
        <td style="padding:10px;border:1px solid #eee;"><strong>Date and time</strong></td>
        <td style="padding:10px;border:1px solid #eee;">{{seminarSlot}}</td>
      </tr>
    </table>

    <p>Your place is confirmed when your payment is complete. Please pay within 15 minutes of registering. After that, your seat can be given to another student.</p>

    <p>We look forward to welcoming you!</p>

    <p style="color:#e83e8c;font-weight:bold;">Team Star Steps</p>
  </div>
</body>
</html>
`;
