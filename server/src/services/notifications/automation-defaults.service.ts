import Automation from "../../models/Automation.js";

/** Adds missing automations and updates only untouched built-in values. */
export async function seedAutomations() {
  const defaults = [
    {
      key: "registration_confirmation",
      name: "Registration confirmation",
      description: "Email sent immediately after a registration is created.",
      trigger: "registration.created",
      studentStage: "Registration Completed",
      channel: "email",
      templateName: "Registration Confirmed - Star Steps",
      templateLanguage: "en",
      variableMappings: [
        { name: "studentName", source: "registration.studentName" },
        { name: "studentId", source: "registration.studentId" },
        { name: "seminarSlot", source: "registration.seminarSlot" },
      ],
      initialDelaySeconds: 0,
      repeatFrequencySeconds: 0,
      maxAttempts: 5,
      retryIntervalSeconds: 300,
      active: true,
      stopConditions: ["registration.cancelled"],
    },
    {
      key: "registration_whatsapp",
      name: "Registration confirmation (WhatsApp)",
      description: "Meta template sent after a registration. Paused until the variables below match the approved template.",
      trigger: "registration.created",
      studentStage: "Registration Completed",
      channel: "whatsapp",
      templateName: "starsteps_registration_success",
      templateLanguage: "en",
      // The approved template decides the number and order. Check them in Meta.
      variableMappings: [
        { name: "studentName", source: "registration.studentName" },
        { name: "studentId", source: "registration.studentId" },
        { name: "seminarName", source: "registration.seminarName" },
        { name: "seminarDate", source: "registration.seminarDate" },
        { name: "seminarTime", source: "registration.seminarTime" },
        { name: "seminarSlot", source: "registration.seminarSlot" },
      ],
      initialDelaySeconds: 0,
      repeatFrequencySeconds: 0,
      maxAttempts: 5,
      retryIntervalSeconds: 300,
      active: false,
      stopConditions: ["registration.cancelled"],
    },
    {
      key: "payment_failed",
      name: "Payment failed",
      description: "Email after a failed payment that was not completed within the initial delay.",
      trigger: "payment.failed",
      studentStage: "Payment Pending",
      channel: "email",
      templateName: "Payment not completed - Star Steps",
      templateLanguage: "en",
      variableMappings: [],
      initialDelaySeconds: 600,
      repeatFrequencySeconds: 0,
      maxAttempts: 5,
      retryIntervalSeconds: 300,
      active: true,
      stopConditions: ["payment.paid", "registration.cancelled"],
    },
    {
      key: "payment_reminder",
      name: "Payment reminder",
      description: "Meta WhatsApp reminder with a single-use payment resume link.",
      trigger: "payment.created",
      studentStage: "Payment Pending",
      channel: "whatsapp",
      templateName: "starsteps_payment_reminder_2",
      templateLanguage: "en",
      variableMappings: [
        { name: "studentName", source: "registration.studentName" },
        { name: "paymentResumeUrl", source: "payment.secureResumeUrl" },
      ],
      initialDelaySeconds: 300,
      repeatFrequencySeconds: 21600,
      maxAttempts: 5,
      retryIntervalSeconds: 300,
      active: true,
      stopConditions: ["payment.paid", "registration.cancelled", "student.archived", "payment.replaced"],
    },
    {
      key: "payment_success_receipt",
      name: "Payment success receipt",
      description: "Email and WhatsApp receipt delivery after payment verification.",
      trigger: "payment.paid",
      studentStage: "Payment Successful",
      channel: "whatsapp",
      templateName: "starsteps_payment_success",
      templateLanguage: "en",
      variableMappings: [
        { name: "studentName", source: "registration.studentName" },
        { name: "seminarName", source: "registration.seminarName" },
      ],
      initialDelaySeconds: 0,
      repeatFrequencySeconds: 0,
      maxAttempts: 8,
      retryIntervalSeconds: 300,
      active: true,
      stopConditions: ["receipt.sent"],
    },
    {
      key: "seminar_rescheduled",
      name: "Seminar rescheduled",
      description: "Email to every registered student when the date or time of a seminar changes.",
      trigger: "seminar.rescheduled",
      studentStage: "Registration Completed",
      channel: "email",
      templateName: "New date - Star Steps",
      templateLanguage: "en",
      variableMappings: [],
      initialDelaySeconds: 0,
      repeatFrequencySeconds: 0,
      maxAttempts: 5,
      retryIntervalSeconds: 300,
      active: true,
      stopConditions: ["registration.cancelled", "seminar.started"],
    },
    {
      key: "seminar_rescheduled_whatsapp",
      name: "Seminar rescheduled (WhatsApp)",
      description: "Meta template for a new date or time. Paused until this template is approved in Meta and the variables below match it.",
      trigger: "seminar.rescheduled",
      studentStage: "Registration Completed",
      channel: "whatsapp",
      templateName: "starsteps_seminar_rescheduled",
      templateLanguage: "en",
      variableMappings: [
        { name: "studentName", source: "registration.studentName" },
        { name: "seminarName", source: "registration.seminarName" },
        { name: "previousSchedule", source: "notice.previousSchedule" },
        { name: "newSchedule", source: "notice.newSchedule" },
      ],
      initialDelaySeconds: 0,
      repeatFrequencySeconds: 0,
      maxAttempts: 5,
      retryIntervalSeconds: 300,
      active: false,
      stopConditions: ["registration.cancelled", "seminar.started"],
    },
    {
      key: "seminar_cancelled",
      name: "Seminar cancelled",
      description: "Email to every registered student when a seminar is cancelled, with the reason if one was entered.",
      trigger: "seminar.cancelled",
      studentStage: "Seminar Cancelled",
      channel: "email",
      templateName: "Cancelled - Star Steps",
      templateLanguage: "en",
      variableMappings: [],
      initialDelaySeconds: 0,
      repeatFrequencySeconds: 0,
      maxAttempts: 5,
      retryIntervalSeconds: 300,
      active: true,
      stopConditions: [],
    },
    {
      key: "seminar_cancelled_whatsapp",
      name: "Seminar cancelled (WhatsApp)",
      description: "Meta template for a cancelled seminar. Paused until this template is approved in Meta and the variables below match it.",
      trigger: "seminar.cancelled",
      studentStage: "Seminar Cancelled",
      channel: "whatsapp",
      templateName: "starsteps_seminar_cancelled",
      templateLanguage: "en",
      variableMappings: [
        { name: "studentName", source: "registration.studentName" },
        { name: "seminarName", source: "registration.seminarName" },
        { name: "previousSchedule", source: "notice.previousSchedule" },
        { name: "reason", source: "notice.reason" },
      ],
      initialDelaySeconds: 0,
      repeatFrequencySeconds: 0,
      maxAttempts: 5,
      retryIntervalSeconds: 300,
      active: false,
      stopConditions: [],
    },
  ];

  for (const automation of defaults) {
    await Automation.updateOne(
      { key: automation.key },
      { $setOnInsert: automation },
      { upsert: true }
    );
  }

  // Migrate only the previous built-in defaults.
  // Preserve administrator-customized timing values.
  await Automation.updateOne(
    {
      key: "payment_reminder",
      initialDelaySeconds: 120,
      repeatFrequencySeconds: 10800,
    },
    {
      $set: {
        initialDelaySeconds: 300,
        repeatFrequencySeconds: 21600,
      },
    }
  );

  // Migrate the older one-hour repeat default as well.
  await Automation.updateOne(
    {
      key: "payment_reminder",
      initialDelaySeconds: 120,
      repeatFrequencySeconds: 3600,
    },
    {
      $set: {
        initialDelaySeconds: 300,
        repeatFrequencySeconds: 21600,
      },
    }
  );

  // Migrate only the previous unlimited built-in failure limit.
  // Preserve administrator-customized values and active status.
  await Automation.updateOne(
    { key: "payment_reminder", maxAttempts: 0 },
    { $set: { maxAttempts: 5 } }
  );

  // These two were shown before they had any effect. Only values that no
  // administrator has saved are changed.
  await Automation.updateOne(
    { key: "registration_confirmation", maxAttempts: 1, retryIntervalSeconds: 0, updatedBy: "" },
    { $set: { maxAttempts: 5, retryIntervalSeconds: 300 } }
  );
  await Automation.updateOne(
    { key: "payment_success_receipt", maxAttempts: 1, updatedBy: "" },
    { $set: { maxAttempts: 8 } }
  );
}

/** Retry limits set under Automations, or the given defaults. */
export const getRetryPolicy = async (key: string, defaultMaxAttempts: number) => {
  const automation = await Automation.findOne({ key }).lean();
  return {
    automation,
    active: automation?.active ?? true,
    maxAttempts: automation?.maxAttempts || defaultMaxAttempts,
    // A short interval would use up every attempt during one brief outage.
    retryIntervalSeconds: Math.max(60, automation?.retryIntervalSeconds || 300),
  };
};

/** Doubles after every failed attempt, up to one day. */
export const retryDelayMs = (attempts: number, retryIntervalSeconds: number) =>
  Math.min(24 * 60 * 60 * 1000, retryIntervalSeconds * 1000 * 2 ** Math.max(0, attempts - 1));
