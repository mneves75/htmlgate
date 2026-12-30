// For a child process under test (`node --import`): the waits it asks for take next to no real time, and each is
// recorded in $WAITS_LOG, so the test asserts the value the program chose. Nothing in the product knows about this.
import { appendFileSync } from "node:fs";

const record = (line) => appendFileSync(process.env.WAITS_LOG, `${line}\n`);

// WAITS=deadline: a network deadline still fires, after a thirtieth of the time asked.
if (process.env.WAITS === "deadline") {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms) => {
    record(`deadline ${ms}`);
    return timeout(Math.ceil(ms / 30));
  };
}

// WAITS=clock: short sleeps return at once and move a clock that stands still otherwise, so a program that polls until
// a deadline gives up after exactly the waiting it asked for.
if (process.env.WAITS === "clock") {
  const start = Date.now();
  const sleep = globalThis.setTimeout;
  let waited = 0;
  Date.now = () => start + waited;
  globalThis.setTimeout = (callback, ms, ...args) => {
    if (ms > 100) return sleep(callback, ms, ...args);
    waited += ms;
    return sleep(callback, 0, ...args);
  };
  process.on("exit", () => record(`waited ${waited}`));
}
