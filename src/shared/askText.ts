/** What "Ask in chat" puts in the message field: what the question is about, with room for the question after it. Never sent by itself. */
const line = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max)
export const askAbout = (what: string): string => `About ${what}: `
export const askPage = (title: string, url: string): string => askAbout(title.trim() && title.trim() !== url ? `the page "${line(title, 160)}" (${url})` : `the page ${url}`)
export const askLink = (text: string, url: string): string => askAbout(text.trim() ? `the link "${line(text, 160)}" (${url})` : `the link ${url}`)
/** Quoted, so what is asked about and the question do not run together. */
export const askQuote = (text: string, from = ''): string => `About this${from ? `, from ${line(from, 600)}` : ''}:\n${text.trim().slice(0, 8000).split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/).map(l => `> ${l}`).join('\n')}\n\n`
