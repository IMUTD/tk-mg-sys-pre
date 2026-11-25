import { expect, it } from "bun:test"
import { parseFaceDescribe, parseFaceInit } from "./face-result"

it("accepts an https face session and ignores extra provider fields", () => {
  const session = parseFaceInit({
    code: "200",
    requestId: "req",
    resultObject: {
      certifyId: "91707dc296d469ad38e4c5efa6a0f24b",
      certifyUrl: "https://t.aliyun.com/face",
      materialInfo: "https://secret.example/face.jpeg",
    },
  })
  expect(session).toEqual({
    certifyId: "91707dc296d469ad38e4c5efa6a0f24b",
    certifyUrl: "https://t.aliyun.com/face",
  })
  expect(JSON.stringify(session)).not.toContain("secret.example")
})

it("keeps an unfinished face check pending and a passed check closed", () => {
  expect(parseFaceDescribe({ code: "424", requestId: "wait" })).toEqual({
    status: "pending",
    requestId: "wait",
  })
  expect(
    parseFaceDescribe({
      code: "200",
      requestId: "done",
      resultObject: {
        passed: "T",
        subCode: "200",
        materialInfo: '{"facialPictureFront":{"pictureUrl":"https://secret.example/a.jpeg"}}',
      },
    }),
  ).toEqual({ status: "passed", requestId: "done" })
  expect(
    parseFaceDescribe({
      code: "200",
      requestId: "no",
      resultObject: { passed: "F", subCode: "205" },
    }),
  ).toEqual({ status: "rejected", errorCode: "face_liveness_failed", requestId: "no" })
})
