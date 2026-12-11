import type { ReactNode } from "react";

export function Intro({
  title,
  body,
  notice,
  children,
}: {
  title: string;
  body: string;
  notice?: string;
  children: ReactNode;
}) {
  return (
    <main className="page">
      <div className="lede">
        <h1>{title}</h1>
        <p>{body}</p>
        {notice ? (
          <p className="notice" role="status">
            {notice}
          </p>
        ) : null}
      </div>
      <div className="actions">{children}</div>
    </main>
  );
}
