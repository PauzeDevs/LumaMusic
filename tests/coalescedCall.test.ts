import test from "node:test";
import assert from "node:assert/strict";
import { createCoalescedCall } from "../services/coalescedCall";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("slider storm is coalesced to latest value per window", async () => {
  const delivered: number[] = [];
  const call = createCoalescedCall<number>((value) => delivered.push(value), 40);
  // Simulate a drag: 100 move events in one burst.
  for (let i = 0; i < 100; i += 1) call.push(i);
  assert.deepEqual(delivered, [0], "only the first value goes out immediately");
  await sleep(60);
  assert.deepEqual(delivered, [0, 99], "newest value delivered once after the window");
});

test("flush delivers the final value immediately on release", () => {
  const delivered: number[] = [];
  const call = createCoalescedCall<number>((value) => delivered.push(value), 10_000);
  call.push(1);
  call.push(2);
  call.push(3);
  call.flush();
  assert.deepEqual(delivered, [1, 3]);
});

test("cancel drops pending value", async () => {
  const delivered: number[] = [];
  const call = createCoalescedCall<number>((value) => delivered.push(value), 20);
  call.push(1);
  call.push(2);
  call.cancel();
  await sleep(40);
  assert.deepEqual(delivered, [1]);
});
