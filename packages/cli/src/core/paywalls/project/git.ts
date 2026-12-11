export function gitHasNoAnswer(error: unknown, extra: RegExp[] = []): boolean {
  const failure = error as { code?: unknown; status?: unknown; stderr?: unknown } | null;
  if (failure?.code === "ENOENT") return true;
  const exit = typeof failure?.code === "number" ? failure.code : failure?.status;
  const stderr = typeof failure?.stderr === "string" ? failure.stderr : String(failure?.stderr ?? "");
  if (exit === 1) return true;
  if (exit !== 128) return false;
  return [/not a git repository/i, ...extra].some((pattern) => pattern.test(stderr));
}
