import { expect, it, vi } from "vitest";
import { createPlayer } from "../../src/webview/player";

it("seeks by whole steps, clamps both ends and only publishes changes", () => {
  const player = createPlayer(3);
  const render = vi.fn();
  const unsubscribe = player.subscribe(render);
  const initial = player.read();
  expect(initial).toEqual({ seq: 0, speed: 1, playing: false });
  player.seek(-1);
  player.seek(NaN);
  player.seek(1.5);
  expect(player.read()).toBe(initial);
  player.seek(1);
  expect(player.read().seq).toBe(1);
  player.seek(4);
  expect(player.read().seq).toBe(3);
  player.seek(3);
  player.seek(2);
  expect(render).toHaveBeenCalledTimes(3);
  unsubscribe();
  player.seek(0);
  expect(player.read()).toEqual(initial);
  expect(render).toHaveBeenCalledTimes(3);
  const empty = createPlayer(0);
  empty.seek(1);
  expect(empty.read().seq).toBe(0);
});

function clock() {
  const ticks: { run(): void; delay: number; cancel: ReturnType<typeof vi.fn> }[] = [];
  const schedule = (run: () => void, delay: number) => {
    const cancel = vi.fn();
    ticks.push({ run, delay, cancel });
    return cancel;
  };
  return { schedule, ticks };
}

it("plays one event per tick and stops at the end without scheduling a replay", () => {
  const { ticks, schedule } = clock();
  const player = createPlayer(3, schedule);
  player.play();
  player.play();
  expect(ticks).toHaveLength(1);
  expect(ticks[0]!.delay).toBe(1000);
  for (let seq = 1; seq <= 3; seq++) {
    ticks[seq - 1]!.run();
    expect(player.read()).toEqual({ seq, speed: 1, playing: seq < 3 });
  }
  player.play();
  createPlayer(0, schedule).play();
  expect(ticks).toHaveLength(3);
});

it("changes only the delay at each speed and ignores superseded ticks", () => {
  const { ticks, schedule } = clock();
  const player = createPlayer(5, schedule);
  player.play();
  player.setSpeed(0.5);
  expect(ticks[0]!.cancel).toHaveBeenCalledOnce();
  expect(ticks[1]!.delay).toBe(2000);
  ticks[0]!.run();
  expect(player.read().seq).toBe(0);
  ticks[1]!.run();
  player.setSpeed(2);
  expect(player.read()).toEqual({ seq: 1, speed: 2, playing: true });
  expect(ticks[3]!.delay).toBe(500);
  ticks[3]!.run();
  player.pause();
  expect(ticks[4]!.cancel).toHaveBeenCalledOnce();
  player.play();
  ticks[4]!.run();
  expect(player.read().seq).toBe(2);
  player.seek(2);
  expect(ticks[5]!.cancel).toHaveBeenCalledOnce();
  expect(player.read().playing).toBe(false);
  player.play();
  player.seek(0);
  ticks.at(-1)!.run();
  expect(player.read()).toEqual({ seq: 0, speed: 2, playing: false });
});
