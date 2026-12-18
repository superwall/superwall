export const servedDocument = (paywall: Record<string, unknown> | undefined, style = "") =>
  `<html><head>${style}</head><body><script id="vike_pageContext" type="application/json">${JSON.stringify(
    {
      pageProps: {
        document: {
          schema: {},
          store: {
            "document:document": { typeName: "document" },
            ...(paywall === undefined
              ? {}
              : { "paywall:paywall": { typeName: "paywall", ...paywall } }),
          },
        },
      },
    },
  )}</script></body></html>`;

export const BACKGROUND_STYLE =
  "<style>html { background-color: #0d0f12ff } html.dark { background-color: #000000ff }</style>";
