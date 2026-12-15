import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createIntake: vi.fn(),
  sendClientInquiryEmail: vi.fn(),
  sendFirmLeadEmail: vi.fn(),
  scheduleEmailReminder: vi.fn(),
  logActivity: vi.fn(),
  getLeadSourceUrl: vi.fn(),
  redisGet: vi.fn(),
  recordEnquiryReferredEvent: vi.fn(),
}));

vi.mock("@/lib/kv", () => ({
  redis: { get: mocks.redisGet },
}));

vi.mock("@/lib/intake", () => ({
  createIntake: mocks.createIntake,
}));

vi.mock("@/lib/resend", () => ({
  sendClientInquiryEmail: mocks.sendClientInquiryEmail,
  sendFirmLeadEmail: mocks.sendFirmLeadEmail,
}));

vi.mock("@/lib/email-reminders/dispatch", () => ({
  scheduleEmailReminder: mocks.scheduleEmailReminder,
}));

vi.mock("@/lib/digest/activity-log", () => ({
  logActivity: mocks.logActivity,
}));

vi.mock("@/lib/lead-source", () => ({
  getLeadSourceUrl: mocks.getLeadSourceUrl,
}));

vi.mock("@/lib/analytics/events", () => ({
  recordEnquiryReferredEvent: mocks.recordEnquiryReferredEvent,
}));

import { selectUrgency } from "@/lib/tools/select-urgency";

const validInput = {
  sessionId: "sess_enq_01",
  urgency: "urgent" as const,
  clientName: "Taylor Smith",
  clientEmail: "taylor@example.com",
  clientPhone: "0412345678",
  matterDescription: "Urgent bail application tomorrow morning",
};

describe("selectUrgency enquiry_referred hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createIntake.mockResolvedValue(undefined);
    mocks.sendClientInquiryEmail.mockResolvedValue(undefined);
    mocks.sendFirmLeadEmail.mockResolvedValue(undefined);
    mocks.scheduleEmailReminder.mockResolvedValue(undefined);
    mocks.logActivity.mockResolvedValue(undefined);
    mocks.getLeadSourceUrl.mockResolvedValue(null);
    mocks.redisGet.mockResolvedValue(null);
    mocks.recordEnquiryReferredEvent.mockResolvedValue(true);
  });

  it("records enquiry_referred right after createIntake succeeds", async () => {
    const result = await selectUrgency.execute!(validInput, {
      toolCallId: "tc-1",
      messages: [],
    });

    expect(result).toMatchObject({ urgency: "urgent" });
    expect(mocks.createIntake).toHaveBeenCalledOnce();
    expect(mocks.recordEnquiryReferredEvent).toHaveBeenCalledWith({
      sessionId: "sess_enq_01",
      urgency: "urgent",
    });
  });

  it("does not record enquiry_referred when createIntake fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.createIntake.mockRejectedValueOnce(new Error("redis unavailable"));

    const result = await selectUrgency.execute!(validInput, {
      toolCallId: "tc-2",
      messages: [],
    });

    expect(result).toMatchObject({ ok: false, error: "intake_save_failed" });
    expect(mocks.recordEnquiryReferredEvent).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
