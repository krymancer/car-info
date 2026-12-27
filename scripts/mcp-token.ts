// Logs in to a Car Info server and prints the access token for an MCP client.
//   bun run mcp:token https://cars.example.com        (asks for the password, or reads APP_PASSWORD)
const server = process.argv[2]?.replace(/\/+$/, "");
if (!server || !/^https?:\/\//.test(server)) {
  console.error("usage: bun run mcp:token <server url, e.g. http://localhost:8080>");
  process.exit(1);
}

const post = (path: string, body: unknown) =>
  fetch(`${server}/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Asks without echoing (no `stty` on Windows, so the password shows there). */
function askPassword(): string {
  const echo = (on: boolean) => {
    if (process.stdin.isTTY && process.platform !== "win32") {
      Bun.spawnSync(["stty", on ? "echo" : "-echo"], { stdin: "inherit" });
    }
  };
  echo(false);
  try {
    return prompt("Password:") ?? "";
  } finally {
    echo(true);
    console.error();
  }
}

const session = (await (await fetch(`${server}/api/session`)).json()) as { auth_required: boolean };
if (!session.auth_required) {
  console.error("This server has no password, so MCP clients don't need a token.");
  process.exit(0);
}
const res = await post("/login", { password: process.env.APP_PASSWORD ?? askPassword() });
const { token, error } = (await res.json()) as { token?: string; error?: string };
if (!token) {
  console.error(error ?? `login failed (${res.status})`);
  process.exit(1);
}
console.log(token);
export {};
