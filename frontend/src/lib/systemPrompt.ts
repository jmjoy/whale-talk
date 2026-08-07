/**
 * Substitutes the `$model` and `$date` placeholders in a system prompt
 * template. Unknown `$word` tokens are left untouched, so a future template
 * update introducing new placeholders never mangles existing text.
 */
export function renderSystemPrompt(template: string, model: string, now = new Date()): string {
  if (!template) return "";
  const date = formatIsoDate(now);
  return template.replace(/\$model|\$date/g, (token) => (token === "$model" ? model : date));
}

function formatIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
