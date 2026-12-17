/**
 * HTML made on the server by `@/lib/resources/rich` (KaTeX + escaped text).
 * The only `dangerouslySetInnerHTML` in Resources, and it only ever receives
 * that renderer's output.
 */
export function Rich({ html, className, as: Tag = "div" }: { html: string; className?: string; as?: "div" | "span" }) {
  return <Tag className={`rs-rich ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
}
