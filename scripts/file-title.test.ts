// 실행: node --import tsx --test scripts/file-title.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { songTitle, titleFromName } from "../src/file-title";

const text = (s: string) => [...Buffer.from(s)];
function mp3(body: number[], id = "TIT2") {
  const n = body.length, all = 10 + n + 10;
  return new Uint8Array([...text("ID3"), 3, 0, 0, 0, 0, all >> 7, all & 127, ...text(id), 0, 0, n >> 8, n & 255, 0, 0, ...body, ...new Array(10).fill(0), 0xff, 0xfb]);
}
const num = (v: number) => [v & 255, v >> 8, 0, 0];

test("파일 안 제목이 먼저다", () => {
  assert.equal(songTitle("01 - x_final.mp3", mp3([3, ...text("밤하늘")])), "밤하늘");
  assert.equal(songTitle("x.mp3", mp3([1, 0xff, 0xfe, ...Buffer.from("밤 하늘\0", "utf16le")])), "밤 하늘");
  const line = text("TITLE=Raven Sky"), body = [...num(0), ...num(1), ...num(line.length), ...line];
  assert.equal(songTitle("x.flac", new Uint8Array([...text("fLaC"), 0x84, 0, 0, body.length, ...body, 0, 0, 0, 0])), "Raven Sky");
});
test("깨진 제목·없는 제목이면 파일 이름을 정리해 쓴다", () => {
  assert.equal(songTitle("밤하늘.mp3", mp3([0, 0xb9, 0xe3, 0xc7, 0xcf, 0xb4, 0xc3])), "밤하늘");
  assert.equal(songTitle("밤하늘.mp3", mp3([3, ...text("Track 01")])), "밤하늘");
  assert.equal(songTitle("밤하늘.mp3", mp3([3, ...text("PLAY X")], "TPE1")), "밤하늘");
  assert.equal(songTitle("밤하늘.mp3", new Uint8Array(4)), "밤하늘");
});
test("파일 이름 정리", () => {
  assert.equal(titleFromName("01 - PLAY X - 밤하늘_final.mp3"), "밤하늘");
  assert.equal(titleFromName("99 Problems.wav"), "99 Problems");
  assert.equal(titleFromName("Love - Part 2.wav"), "Love - Part 2");
  assert.equal(titleFromName("Holy_Night_Party.mp3"), "Holy Night Party");
  assert.equal(titleFromName("final.mp3"), "final");
});
