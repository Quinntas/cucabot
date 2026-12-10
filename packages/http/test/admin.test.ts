import { describe, expect, test } from "bun:test";
import { deliveryView } from "../src/api/admin.ts";

const delivery = {
  id: 1,
  guid: "abc",
  delivered_at: "2026-12-09T10:00:00Z",
  redelivery: false,
  duration: 0.4,
  status: "OK",
  status_code: 200,
  event: "pull_request",
  action: "opened",
  installation_id: 7,
  repository_id: 10,
};

describe("deliveryView", () => {
  test("marks 2xx deliveries ok", () => {
    expect(deliveryView(delivery)).toMatchObject({
      id: 1,
      ok: true,
      event: "pull_request",
      action: "opened",
      repositoryId: 10,
      durationSeconds: 0.4,
    });
  });

  test("marks errors and timeouts (status code 0) as failed", () => {
    expect(
      deliveryView({ ...delivery, status: "Invalid HTTP Response: 503", status_code: 503 }).ok,
    ).toBe(false);
    expect(deliveryView({ ...delivery, status: "timed out", status_code: 0 }).ok).toBe(false);
  });
});
