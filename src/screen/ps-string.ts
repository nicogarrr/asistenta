/**
 * Literal de texto para un script de PowerShell.
 *
 * PowerShell trata como comilla simple no solo `'` sino también U+2018, U+2019, U+201A y
 * U+201B. Duplicar solo la `'` ASCII deja que una ruta como `C:\Users\O’Brien\...` (o una
 * tecla `’`) cierre la cadena a mitad y el script falle al analizarse. Si el texto lleva una
 * de esas comillas se pasa en base64, que no tiene nada que escapar; si no, sale igual que
 * siempre (`'texto'` con `'` duplicada).
 */
const SMART_SINGLE_QUOTES = /[\u2018\u2019\u201a\u201b]/;

export function psString(value: string): string {
  if (!SMART_SINGLE_QUOTES.test(value)) return `'${value.replace(/'/g, "''")}'`;
  const b64 = Buffer.from(value, 'utf8').toString('base64');
  return `([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}')))`;
}
