// `pnpm run token revoke-all`: one command for a leaked token or the Author's lost laptop. It first checks that Wrangler
// and cf act on the same account and match the Instance's Worker and Access application. Then it ends the Author's
// session with the Cloudflare team, which would bring a new sign-in without a question, then every Access sign-in, so a
// stolen session cannot make a token while the rest runs, then every token, then every open ticket (a new TICKET_KEY).
// One step that fails keeps none of the others from ending what they end. Each is safe to repeat, so a failure is
// recovered by running the command again.
import { describe, expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { revokeAll } from "../scripts/token.mjs";

const steps = (log: string[], ...fail: string[]) => ({
  checkAccount: () => { log.push("account"); if (fail.includes("account")) throw new Error("Wrangler and cf use different accounts"); return "Wrangler and cf use the same one"; },
  endTeamSession: () => { log.push("team"); if (fail.includes("team")) throw new Error("cf refused"); return "ended"; },
  revokeSessions: () => { log.push("sign-ins"); if (fail.includes("sign-ins")) throw new Error("cf down"); return "revoked"; },
  revokeTokens: () => { log.push("tokens"); if (fail.includes("tokens")) throw new Error("d1 down"); return "3 revoked"; },
  rotateTicketKey: () => { log.push("ticket key"); if (fail.includes("ticket key")) throw new Error("wrangler down"); return "replaced"; },
});

describe("revoke-all", () => {
  test("on a deployed Instance it checks the account, then ends the Author's team session, Access sign-ins, tokens and tickets, in that order", () => {
    const log: string[] = [];
    const out: string[] = [];
    revokeAll(steps(log), { local: false, say: (l: string) => out.push(l) });
    expect(log).toEqual(["account", "team", "sign-ins", "tokens", "ticket key"]);
    expect(out).toEqual(["Account: Wrangler and cf use the same one.", "Your team session: ended.", "Access sign-ins: revoked.", "Tokens: 3 revoked.", "Ticket key: replaced."]);
  });

  test("on two accounts it touches nothing", () => {
    const log: string[] = [];
    expect(() => revokeAll(steps(log, "account"), { local: false, say: () => {} })).toThrow(/^Account: .*different accounts\nNo other step ran\.\n/);
    expect(log).toEqual(["account"]);
  });

  test("a failed step stops none of the others, and every failure is told with how to run it again", () => {
    const log: string[] = [];
    const out: string[] = [];
    expect(() => revokeAll(steps(log, "team", "sign-ins", "ticket key"), { local: false, say: (l: string) => out.push(l) }))
      .toThrow(/^Your team session: cf refused\nAccess sign-ins: cf down\nTicket key: wrangler down\n.*revoke-all --config instance\.json again/);
    expect(log).toEqual(["account", "team", "sign-ins", "tokens", "ticket key"]);
    expect(out).toEqual(["Account: Wrangler and cf use the same one.", "Tokens: 3 revoked."]);
  });

  test("the retry names the Instance's config, so following it verbatim targets the same Instance", () => {
    expect(() => revokeAll(steps([], "tokens"), { local: false, config: ".instance/production.json", say: () => {} }))
      .toThrow(/pnpm run token revoke-all --config \.instance\/production\.json again/);
  });

  test("a failed local run's retry stays local, so following it never touches the deployed Instance", () => {
    expect(() => revokeAll(steps([], "tokens"), { local: true, config: ".instance/production.json", persistTo: ".wrangler/state", say: () => {} }))
      .toThrow(/run pnpm run token revoke-all --config \.instance\/production\.json --local --persist-to \.wrangler\/state again\./);
  });

  test("the retry quotes a path a shell would split", () => {
    expect(() => revokeAll(steps([], "tokens"), { local: true, config: "my dir/it's.json", persistTo: "/tmp/a b", say: () => {} }))
      .toThrow(/--config 'my dir\/it'\\''s\.json' --local --persist-to '\/tmp\/a b' again\./);
  });

  test("against a local database it revokes the tokens only, and says what it left", () => {
    const log: string[] = [];
    const out: string[] = [];
    revokeAll(steps(log), { local: true, say: (l: string) => out.push(l) });
    expect(log).toEqual(["tokens"]);
    expect(out.join("\n")).toContain("--local");
  });
});
