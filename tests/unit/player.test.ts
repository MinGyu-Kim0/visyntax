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
