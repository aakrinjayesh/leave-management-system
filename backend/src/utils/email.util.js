const { Resend } = require("resend");
const env = require("../config/env");

// Sent over Resend's HTTPS API (port 443) rather than SMTP, because Render's
// free tier blocks outbound SMTP ports. Created only when a key is set, so
// local dev still runs without one (see sendViaResend's stub below).
const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;

const sendViaResend = async ({ to, subject, html }) => {
  if (!resend) {
    if (env.NODE_ENV === "production") {
      throw new Error("RESEND_API_KEY is not set - cannot send email.");
    }
    console.log(`[MAIL] RESEND_API_KEY not set - skipped sending "${subject}" to ${to}`);
    return { stubbed: true, messageId: null };
  }

  const { data, error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to: Array.isArray(to) ? to : [to],
    subject,
    html,
  });

  // The SDK reports failures in `error` instead of throwing; throw here so
  // callers' try/catch blocks see the failure.
  if (error) {
    console.error("Resend failed to send email:", { to, subject, error });
    throw new Error(`Email send failed: ${error.message || error.name}`);
  }

  return { stubbed: false, messageId: data?.id };
};

const otpEmailTemplates = {
  REGISTER: {
    subject: "Activate your Employee Portal account",
    heading: "Activate your account",
    intro: "Use the code below to verify your email and set up your password.",
  },
  LOGIN: {
    subject: "Your Employee Portal login code",
    heading: "Confirm your login",
    intro: "Use the code below to finish signing in.",
  },
  FORGOT_PASSWORD: {
    subject: "Reset your Employee Portal password",
    heading: "Reset your password",
    intro: "Use the code below to verify it's you and set a new password.",
  },
};

const buildOtpEmailHtml = ({ heading, intro, otp, firstName, minutes }) => `
  <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #1f2937;">
    <h2 style="margin-bottom: 8px;">${heading}</h2>
    <p>Hi ${firstName || "there"},</p>
    <p>${intro}</p>
    <div style="font-size: 32px; font-weight: 700; letter-spacing: 8px; background: #f3f4f6; padding: 16px 24px; border-radius: 8px; text-align: center; margin: 24px 0;">
      ${otp}
    </div>
    <p>This code expires in ${minutes} minutes. If you didn't request this, you can safely ignore this email.</p>
    <p style="margin-top: 32px; color: #6b7280; font-size: 13px;">Employee Portal</p>
  </div>
`;

const sendOtpEmail = async ({ to, firstName, purpose, otp, minutes }) => {
  const template = otpEmailTemplates[purpose] || otpEmailTemplates.LOGIN;

  const html = buildOtpEmailHtml({
    ...template,
    otp,
    firstName,
    minutes,
  });

  if (env.NODE_ENV !== "production") {
    console.log(
      `\n[OTP] To: ${to} | Purpose: ${purpose} | OTP: ${otp} (expires in ${minutes}m)\n`,
    );
  }

  return sendMail({
    to,
    subject: template.subject,
    html,
  });
};

// ---------- Leave-request notifications ----------

const formatDateShort = (date) =>
  new Date(date).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

// YYYY-MM-DD - matches what the frontend's own date inputs/anchors expect
// (e.g. TimesheetDetailView's ?date= query param).
const toDateInputValue = (date) => new Date(date).toISOString().slice(0, 10);

// Builds an absolute link into the app that always goes through login first
// - `targetPath` is where the person should land once they're signed in
// (read by LoginPage/VerifyOtpPage's post-login redirect). Works whether the
// recipient is already logged in elsewhere or not: an active session on
// click just breezes through login and lands on targetPath anyway.
const buildLoginRedirectUrl = (targetPath) =>
  `${env.CLIENT_URL}/login?redirect=${encodeURIComponent(targetPath)}`;

const buildLeaveEmailHtml = ({
  heading,
  intro,
  detailsRows,
  footerNote,
  ctaButton,
}) => `
  <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #1f2937;">
    <h2 style="margin-bottom: 8px;">${heading}</h2>
    <p>${intro}</p>
    <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
      ${detailsRows
        .map(
          ([label, value]) => `
        <tr>
          <td style="padding: 6px 0; color: #6b7280; font-size: 13px; width: 140px; vertical-align: top;">${label}</td>
          <td style="padding: 6px 0; font-size: 14px; font-weight: 600;">${value}</td>
        </tr>`,
        )
        .join("")}
    </table>
    ${
      ctaButton
        ? `<p style="margin: 24px 0;">
      <a href="${ctaButton.url}" style="display: inline-block; background: #4c2a86; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 10px 20px; border-radius: 6px;">${ctaButton.label}</a>
    </p>`
        : ""
    }
    ${footerNote ? `<p style="color: #6b7280; font-size: 13px;">${footerNote}</p>` : ""}
    <p style="margin-top: 32px; color: #6b7280; font-size: 13px;">Employee Portal</p>
  </div>
`;

const sendMail = async ({ to, subject, html, logLabel }) => {
  if (env.NODE_ENV !== "production") {
    console.log(`\n[MAIL] To: ${to} | ${logLabel || subject}\n`);
  }

  return sendViaResend({
    to,
    subject,
    html,
  });
};

const sendLeaveSubmittedEmail = async ({
  to,
  managerFirstName,
  employeeName,
  leaveName,
  startDate,
  endDate,
  totalDays,
  reason,
  leaveRequestId,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "New leave request",
    intro: `Hi ${managerFirstName || "there"}, ${employeeName} has submitted a leave request for your review.`,
    detailsRows: [
      ["Leave type", leaveName],
      ["Dates", `${formatDateShort(startDate)} – ${formatDateShort(endDate)}`],
      ["Days", String(totalDays)],
      ["Reason", reason],
    ],
    ctaButton: leaveRequestId
      ? {
          label: "Review this request",
          url: buildLoginRedirectUrl(
            `/manager/leave-requests?requestId=${leaveRequestId}`,
          ),
        }
      : null,
    footerNote: "Log in to Employee Portal to approve or decline this request.",
  });

  return sendMail({
    to,
    subject: `Leave request from ${employeeName}`,
    html,
    logLabel: `Leave request submitted by ${employeeName}`,
  });
};

// Sent as a backup/FYI notice to the recipient's own manager when the
// recipient currently has an approved leave covering today - the recipient
// stays the approver on record, this is just so the request doesn't sit
// unseen while they're away.
const sendManagerOnLeaveNoticeEmail = async ({
  to,
  escalationManagerFirstName,
  employeeName,
  recipientName,
  leaveName,
  startDate,
  endDate,
  totalDays,
  reason,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "Leave request - manager currently on leave",
    intro: `Hi ${escalationManagerFirstName || "there"}, ${employeeName} submitted a leave request to ${recipientName}, who is currently on approved leave. You're being notified as a backup in case this needs attention.`,
    detailsRows: [
      ["Leave type", leaveName],
      ["Dates", `${formatDateShort(startDate)} – ${formatDateShort(endDate)}`],
      ["Days", String(totalDays)],
      ["Reason", reason],
      ["Sent to", recipientName],
    ],
    footerNote: `${recipientName} is still the approver on record for this request.`,
  });

  return sendMail({
    to,
    subject: `${employeeName}'s leave request - ${recipientName} is on leave`,
    html,
    logLabel: `Backup notice: ${recipientName} on leave, request from ${employeeName}`,
  });
};

const sendLeaveDecisionEmail = async ({
  to,
  employeeFirstName,
  leaveName,
  startDate,
  endDate,
  totalDays,
  status,
  managerName,
  remarks,
  leaveRequestId,
}) => {
  const isApproved = status === "APPROVED";
  const html = buildLeaveEmailHtml({
    heading: isApproved ? "Leave request approved" : "Leave request declined",
    intro: `Hi ${employeeFirstName || "there"}, your leave request has been ${
      isApproved ? "approved" : "declined"
    } by ${managerName}.`,
    detailsRows: [
      ["Leave type", leaveName],
      ["Dates", `${formatDateShort(startDate)} – ${formatDateShort(endDate)}`],
      ["Days", String(totalDays)],
      ...(remarks ? [["Remarks", remarks]] : []),
    ],
    ctaButton: leaveRequestId
      ? {
          label: "View this request",
          url: buildLoginRedirectUrl(
            `/employee/leave-requests?requestId=${leaveRequestId}`,
          ),
        }
      : null,
  });

  return sendMail({
    to,
    subject: `Your leave request was ${isApproved ? "approved" : "declined"}`,
    html,
    logLabel: `Leave ${status} for ${employeeFirstName}`,
  });
};

const sendLeaveCancelledEmail = async ({
  to,
  managerFirstName,
  employeeName,
  leaveName,
  startDate,
  endDate,
  leaveRequestId,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "Leave request cancelled",
    intro: `Hi ${managerFirstName || "there"}, ${employeeName} has cancelled their pending leave request.`,
    detailsRows: [
      ["Leave type", leaveName],
      ["Dates", `${formatDateShort(startDate)} – ${formatDateShort(endDate)}`],
    ],
    ctaButton: leaveRequestId
      ? {
          label: "View in Employee Portal",
          url: buildLoginRedirectUrl(
            `/manager/leave-requests?requestId=${leaveRequestId}`,
          ),
        }
      : null,
  });

  return sendMail({
    to,
    subject: `${employeeName} cancelled a leave request`,
    html,
    logLabel: `Leave cancelled by ${employeeName}`,
  });
};

// ---------- Birthday notifications ----------

const buildSimpleEmailHtml = ({ heading, intro, footerNote, ctaButton }) => `
  <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #1f2937;">
    <h2 style="margin-bottom: 8px;">${heading}</h2>
    <p>${intro}</p>
    ${
      ctaButton
        ? `<p style="margin: 24px 0;">
      <a href="${ctaButton.url}" style="display: inline-block; background: #4c2a86; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 10px 20px; border-radius: 6px;">${ctaButton.label}</a>
    </p>`
        : ""
    }
    ${footerNote ? `<p style="color: #6b7280; font-size: 13px;">${footerNote}</p>` : ""}
    <p style="margin-top: 32px; color: #6b7280; font-size: 13px;">Employee Portal</p>
  </div>
`;

const sendBirthdayEmployeeEmail = async ({ to, firstName }) => {
  const html = buildSimpleEmailHtml({
    heading: "🎉 Happy Birthday!",
    intro: `Hi ${firstName}, wishing you a very happy birthday! Have a great day.`,
  });

  return sendMail({
    to,
    subject: `Happy Birthday, ${firstName}!`,
    html,
    logLabel: `Birthday wishes for ${firstName}`,
  });
};

const sendBirthdayManagerNoticeEmail = async ({
  to,
  managerFirstName,
  employeeName,
}) => {
  const html = buildSimpleEmailHtml({
    heading: "🎂 Team birthday today",
    intro: `Hi ${managerFirstName || "there"}, today is ${employeeName}'s birthday - might be a nice moment to wish them well.`,
  });

  return sendMail({
    to,
    subject: `Today is ${employeeName}'s birthday`,
    html,
    logLabel: `Birthday notice: ${employeeName} to manager`,
  });
};

// Broadcast version of the birthday notice, sent to every active account
// instead of just a manager - used when the birthday person is an Admin,
// since Admins typically have no manager to notify.
const sendAdminBirthdayBroadcastEmail = async ({
  to,
  recipientFirstName,
  adminName,
}) => {
  const html = buildSimpleEmailHtml({
    heading: "🎂 It's your admin's birthday!",
    intro: `Hi ${recipientFirstName || "there"}, today is ${adminName}'s birthday - your admin! Might be a nice moment to wish them well.`,
  });

  return sendMail({
    to,
    subject: `Today is ${adminName}'s birthday`,
    html,
    logLabel: `Admin birthday broadcast: ${adminName} to ${to}`,
  });
};

// ---------- Work anniversary notifications ----------

const yearWord = (years) => (years === 1 ? "1 year" : `${years} years`);

const sendAnniversaryEmployeeEmail = async ({ to, firstName, years }) => {
  const html = buildSimpleEmailHtml({
    heading: "🎉 Happy Work Anniversary!",
    intro: `Hi ${firstName}, congratulations on completing ${yearWord(years)} with us! Thank you for your contribution.`,
  });

  return sendMail({
    to,
    subject: `Happy ${yearWord(years)} work anniversary, ${firstName}!`,
    html,
    logLabel: `Anniversary wishes for ${firstName} (${yearWord(years)})`,
  });
};

const sendAnniversaryManagerNoticeEmail = async ({
  to,
  managerFirstName,
  employeeName,
  years,
}) => {
  const html = buildSimpleEmailHtml({
    heading: "🎉 Team work anniversary today",
    intro: `Hi ${managerFirstName || "there"}, today ${employeeName} completes ${yearWord(
      years,
    )} with us - might be a nice moment to congratulate them.`,
  });

  return sendMail({
    to,
    subject: `${employeeName} completes ${yearWord(years)} today`,
    html,
    logLabel: `Anniversary notice: ${employeeName} (${yearWord(years)}) to manager`,
  });
};

// ---------- Timesheet notifications ----------

const sendTimesheetSubmittedEmail = async ({
  to,
  recipientFirstName,
  employeeName,
  weekStartDate,
  weekEndDate,
  totalHours,
  submissionId,
  employeeId,
  viewerRole,
}) => {
  // Manager has a flat, all-reports list to act from directly; admin has no
  // such flat list (see AllTimesheetsPage) so lands on that employee's own
  // detail view instead, anchored to the right week via ?date=.
  const targetPath =
    viewerRole === "MANAGER"
      ? `/manager/timesheets?submissionId=${submissionId}`
      : `/admin/users/${employeeId}/timesheet?date=${toDateInputValue(weekStartDate)}&submissionId=${submissionId}`;
  const html = buildLeaveEmailHtml({
    heading: "Timesheet submitted",
    intro: `Hi ${recipientFirstName || "there"}, ${employeeName} submitted their timesheet for the week of ${formatDateShort(weekStartDate)} – ${formatDateShort(weekEndDate)}.`,
    detailsRows: [
      [
        "Week",
        `${formatDateShort(weekStartDate)} – ${formatDateShort(weekEndDate)}`,
      ],
      ["Total hours", String(totalHours)],
    ],
    ctaButton: submissionId
      ? {
          label: "Review this timesheet",
          url: buildLoginRedirectUrl(targetPath),
        }
      : null,
    footerNote: "Log in to Employee Portal to review it.",
  });

  return sendMail({
    to,
    subject: `${employeeName}'s timesheet for the week of ${formatDateShort(weekStartDate)}`,
    html,
    logLabel: `Timesheet submitted by ${employeeName} to ${to}`,
  });
};

const sendTimesheetDecisionEmail = async ({
  to,
  employeeFirstName,
  weekStartDate,
  weekEndDate,
  totalHours,
  status,
  managerName,
  remarks,
  submissionId,
}) => {
  const isApproved = status === "APPROVED";
  const html = buildLeaveEmailHtml({
    heading: isApproved ? "Timesheet approved" : "Timesheet declined",
    intro: `Hi ${employeeFirstName || "there"}, your timesheet for the week of ${formatDateShort(weekStartDate)} – ${formatDateShort(weekEndDate)} has been ${
      isApproved ? "approved" : "declined"
    } by ${managerName}.`,
    detailsRows: [
      [
        "Week",
        `${formatDateShort(weekStartDate)} – ${formatDateShort(weekEndDate)}`,
      ],
      ["Total hours", String(totalHours)],
      ...(remarks ? [["Remarks", remarks]] : []),
    ],
    ctaButton: submissionId
      ? {
          label: "View this timesheet",
          url: buildLoginRedirectUrl(`/timesheet?submissionId=${submissionId}`),
        }
      : null,
  });

  return sendMail({
    to,
    subject: `Your timesheet was ${isApproved ? "approved" : "declined"}`,
    html,
    logLabel: `Timesheet ${status} for ${employeeFirstName}`,
  });
};

// ---------- Resignation notifications ----------

const resignationPath = (viewerRole, resignationId) =>
  viewerRole === "MANAGER"
    ? `/manager/resignations?requestId=${resignationId}`
    : `/admin/resignations?requestId=${resignationId}`;

const sendResignationSubmittedEmail = async ({
  to,
  recipientFirstName,
  employeeName,
  proposedLastWorkingDate,
  reason,
  resignationId,
  viewerRole,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "New resignation submitted",
    intro: `Hi ${recipientFirstName || "there"}, ${employeeName} has submitted their resignation.`,
    detailsRows: [
      ["Proposed last working day", formatDateShort(proposedLastWorkingDate)],
      ["Reason", reason],
    ],
    ctaButton: resignationId
      ? {
          label:
            viewerRole === "ADMIN"
              ? "Review this resignation"
              : "View this resignation",
          url: buildLoginRedirectUrl(
            resignationPath(viewerRole, resignationId),
          ),
        }
      : null,
    footerNote: "Log in to Employee Portal to accept or reject it.",
  });

  return sendMail({
    to,
    subject: `Resignation submitted by ${employeeName}`,
    html,
    logLabel: `Resignation submitted by ${employeeName} to ${to}`,
  });
};

const sendResignationDecisionEmail = async ({
  to,
  employeeFirstName,
  status,
  lastWorkingDate,
  decidedByName,
}) => {
  const isAccepted = status === "ACCEPTED";
  const html = buildLeaveEmailHtml({
    heading: isAccepted ? "Resignation accepted" : "Resignation rejected",
    intro: `Hi ${employeeFirstName || "there"}, your resignation has been ${
      isAccepted ? "accepted" : "rejected"
    } by ${decidedByName}.`,
    detailsRows: isAccepted
      ? [["Confirmed last working day", formatDateShort(lastWorkingDate)]]
      : [],
    ctaButton: {
      label: "View your profile",
      url: buildLoginRedirectUrl("/profile"),
    },
    footerNote: isAccepted
      ? "Please reach out to your manager or admin if you have any questions about your last working day."
      : "You can submit a new resignation at any time if you still wish to.",
  });

  return sendMail({
    to,
    subject: `Your resignation was ${isAccepted ? "accepted" : "rejected"}`,
    html,
    logLabel: `Resignation ${status} for ${employeeFirstName}`,
  });
};

const sendResignationWithdrawnEmail = async ({
  to,
  recipientFirstName,
  employeeName,
  resignationId,
  viewerRole,
}) => {
  const html = buildSimpleEmailHtml({
    heading: "Resignation withdrawn",
    intro: `Hi ${recipientFirstName || "there"}, ${employeeName} has withdrawn their resignation - no further action needed.`,
    ctaButton: resignationId
      ? {
          label: "View in Employee Portal",
          url: buildLoginRedirectUrl(
            resignationPath(viewerRole, resignationId),
          ),
        }
      : null,
  });

  return sendMail({
    to,
    subject: `${employeeName} withdrew their resignation`,
    html,
    logLabel: `Resignation withdrawn by ${employeeName} to ${to}`,
  });
};

// ---------- Account exit notifications ----------

const sendExitNotificationEmail = async ({
  to,
  recipientFirstName,
  employeeName,
  exitDate,
  isSelf,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "Account exited",
    intro: isSelf
      ? `Hi ${recipientFirstName || "there"}, your account has been marked inactive.`
      : `Hi ${recipientFirstName || "there"}, ${employeeName}'s account has been marked inactive.`,
    detailsRows: [["Exit date", formatDateShort(exitDate)]],
    // Only the exited person gets a button (their own Profile) - there's no
    // single sensible page to send a manager/admin FYI copy to (an admin
    // could go to that employee's own details page, but a manager has no
    // equivalent), so those copies stay button-less rather than guessing.
    ctaButton: isSelf
      ? { label: "View your profile", url: buildLoginRedirectUrl("/profile") }
      : null,
  });

  return sendMail({
    to,
    subject: isSelf
      ? "Your account has been exited"
      : `${employeeName}'s account has been exited`,
    html,
    logLabel: `Exit notice for ${employeeName} to ${to}`,
  });
};

const sendAdminAccessRemovedEmail = async ({
  to,
  firstName,
  removedByName,
}) => {
  const html = buildSimpleEmailHtml({
    heading: "Admin access removed",
    intro: `Hi ${firstName || "there"}, ${removedByName} has removed your admin access. You now have a regular employee account.`,
    ctaButton: {
      label: "View your profile",
      url: buildLoginRedirectUrl("/profile"),
    },
  });

  return sendMail({
    to,
    subject: "Your admin access has been removed",
    html,
    logLabel: `Admin access removed for ${firstName} (${to})`,
  });
};

const sendAdminAccessGrantedEmail = async ({
  to,
  firstName,
  grantedByName,
}) => {
  const html = buildSimpleEmailHtml({
    heading: "You're now an admin",
    intro: `Hi ${firstName || "there"}, ${grantedByName} has made you an admin. You can now manage accounts, projects, leave policy, reports and payslips.`,
    ctaButton: {
      label: "Open Employee Portal",
      url: buildLoginRedirectUrl("/profile"),
    },
    footerNote: "Log in to Employee Portal to see the new admin sections.",
  });

  return sendMail({
    to,
    subject: "You've been made an admin",
    html,
    logLabel: `Admin access granted to ${firstName} (${to})`,
  });
};

// ---------- WFH notifications ----------

const wfhPath = (viewerRole, wfhRequestId) =>
  viewerRole === "MANAGER"
    ? `/manager/wfh-requests?requestId=${wfhRequestId}`
    : `/admin/wfh-requests?requestId=${wfhRequestId}`;

const sendWfhSubmittedEmail = async ({
  to,
  recipientFirstName,
  employeeName,
  startDate,
  endDate,
  reason,
  wfhRequestId,
  viewerRole,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "New WFH request",
    intro: `Hi ${recipientFirstName || "there"}, ${employeeName} has requested to work from home.`,
    detailsRows: [
      ["Dates", `${formatDateShort(startDate)} – ${formatDateShort(endDate)}`],
      ["Reason", reason],
    ],
    ctaButton: wfhRequestId
      ? {
          label: "Review this request",
          url: buildLoginRedirectUrl(wfhPath(viewerRole, wfhRequestId)),
        }
      : null,
    footerNote: "Log in to Employee Portal to approve or reject this request.",
  });

  return sendMail({
    to,
    subject: `WFH request from ${employeeName}`,
    html,
    logLabel: `WFH request submitted by ${employeeName} to ${to}`,
  });
};

const WFH_DECISION_HEADING = {
  APPROVED: "WFH request approved",
  REJECTED: "WFH request rejected",
  CANCELLED: "WFH approval revoked",
};

// One template for approve / reject / revoke, and for both the employee (it's
// "your" request) and an admin/manager copy (it's "{name}'s" request).
const sendWfhDecisionEmail = async ({
  to,
  recipientFirstName,
  employeeName,
  startDate,
  endDate,
  status,
  decidedByName,
  remarks,
  isEmployee,
  wfhRequestId,
  viewerRole,
}) => {
  const verb =
    status === "APPROVED"
      ? "approved"
      : status === "REJECTED"
        ? "rejected"
        : "revoked";
  const whose = isEmployee ? "Your" : `${employeeName}'s`;
  const html = buildLeaveEmailHtml({
    heading: WFH_DECISION_HEADING[status] || "WFH request updated",
    intro: `Hi ${recipientFirstName || "there"}, ${isEmployee ? "your" : `${employeeName}'s`} WFH request has been ${verb} by ${decidedByName}.`,
    detailsRows: [
      ["Dates", `${formatDateShort(startDate)} – ${formatDateShort(endDate)}`],
      ...(remarks ? [["Remarks", remarks]] : []),
    ],
    ctaButton: wfhRequestId
      ? {
          label: "View this request",
          url: buildLoginRedirectUrl(
            isEmployee
              ? `/wfh?requestId=${wfhRequestId}`
              : wfhPath(viewerRole, wfhRequestId),
          ),
        }
      : null,
  });

  return sendMail({
    to,
    subject: isEmployee
      ? `Your WFH request was ${verb}`
      : `${whose} WFH request was ${verb}`,
    html,
    logLabel: `WFH ${status} for ${employeeName} to ${to}`,
  });
};

const sendWfhWithdrawnEmail = async ({
  to,
  recipientFirstName,
  employeeName,
  startDate,
  endDate,
  wfhRequestId,
  viewerRole,
}) => {
  const html = buildSimpleEmailHtml({
    heading: "WFH request withdrawn",
    intro: `Hi ${recipientFirstName || "there"}, ${employeeName} has withdrawn their WFH request for ${formatDateShort(
      startDate,
    )} – ${formatDateShort(endDate)} - no further action needed.`,
    ctaButton: wfhRequestId
      ? {
          label: "View in Employee Portal",
          url: buildLoginRedirectUrl(wfhPath(viewerRole, wfhRequestId)),
        }
      : null,
  });

  return sendMail({
    to,
    subject: `${employeeName} withdrew a WFH request`,
    html,
    logLabel: `WFH withdrawn by ${employeeName} to ${to}`,
  });
};

// ---------- Timesheet: logged on behalf + month-end reminder ----------

const sendTimesheetLoggedEmail = async ({
  to,
  employeeFirstName,
  weekStartDate,
  weekEndDate,
  actorName,
  submissionId,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "Timesheet logged for you",
    intro: `Hi ${employeeFirstName || "there"}, ${actorName} has logged and approved a timesheet on your behalf.`,
    detailsRows: [
      [
        "Period",
        `${formatDateShort(weekStartDate)} – ${formatDateShort(weekEndDate)}`,
      ],
    ],
    ctaButton: submissionId
      ? {
          label: "View this timesheet",
          url: buildLoginRedirectUrl(`/timesheet?submissionId=${submissionId}`),
        }
      : null,
    footerNote: "Log in to Employee Portal to review it.",
  });

  return sendMail({
    to,
    subject: "A timesheet was logged for you",
    html,
    logLabel: `Timesheet logged for ${employeeFirstName} by ${actorName}`,
  });
};

const sendTimesheetReminderEmail = async ({
  to,
  firstName,
  monthLabel,
  projectName,
  missingCount,
}) => {
  const weekWord = missingCount === 1 ? "week" : "weeks";
  const html = buildSimpleEmailHtml({
    heading: "Timesheet not submitted",
    intro: `Hi ${firstName || "there"}, it's the last week of ${monthLabel} and your ${projectName} timesheet is still missing for ${missingCount} earlier ${weekWord} this month. Please submit it before the month ends.`,
    ctaButton: {
      label: "Fill in your timesheet",
      url: buildLoginRedirectUrl("/timesheet"),
    },
    footerNote: "Log in to Employee Portal to fill it in.",
  });

  return sendMail({
    to,
    subject: `Reminder: ${projectName} timesheet not submitted`,
    html,
    logLabel: `Timesheet reminder to ${firstName} (${to})`,
  });
};

// ---------- Salary structure / leave policy / project changes ----------

const sendSalaryStructureUpdatedEmail = async ({
  to,
  firstName,
  ctc,
  effectiveFrom,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "Salary structure updated",
    intro: `Hi ${firstName || "there"}, your salary structure has been updated by the admin team.`,
    detailsRows: [
      ["New CTC (annual)", `₹${Number(ctc || 0).toLocaleString("en-IN")}`],
      ["Effective from", formatDateShort(effectiveFrom)],
    ],
    ctaButton: {
      label: "View your profile",
      url: buildLoginRedirectUrl("/profile"),
    },
    footerNote:
      "Log in to Employee Portal to see the full breakdown on your profile.",
  });

  return sendMail({
    to,
    subject: "Your salary structure has been updated",
    html,
    logLabel: `Salary structure updated for ${firstName} (${to})`,
  });
};

const sendLeavePolicyChangedEmail = async ({
  to,
  recipientFirstName,
  message,
}) => {
  const html = buildSimpleEmailHtml({
    heading: "Leave policy updated",
    intro: `Hi ${recipientFirstName || "there"}, ${message}`,
    footerNote:
      "Log in to Employee Portal to review the current leave rules and holidays.",
  });

  return sendMail({
    to,
    subject: "Leave policy updated",
    html,
    logLabel: `Leave policy change notice to ${to}`,
  });
};

const sendProjectChangedEmail = async ({ to, recipientFirstName, message }) => {
  const html = buildSimpleEmailHtml({
    heading: "Project list updated",
    intro: `Hi ${recipientFirstName || "there"}, ${message}`,
    footerNote:
      "Log in to Employee Portal to see the current projects and members.",
  });

  return sendMail({
    to,
    subject: "Project list updated",
    html,
    logLabel: `Project change notice to ${to}`,
  });
};

// ---------- Profile change: employee confirmation + admin FYI ----------

const sendProfileChangeEmployeeEmail = async ({
  to,
  firstName,
  sectionLabel,
}) => {
  const html = buildSimpleEmailHtml({
    heading: `${sectionLabel} updated`,
    intro: `Hi ${firstName || "there"}, your ${sectionLabel} on Employee Portal was just updated.`,
    ctaButton: {
      label: "View your profile",
      url: buildLoginRedirectUrl("/profile"),
    },
    footerNote: "If this wasn't you, contact your admin straight away.",
  });

  return sendMail({
    to,
    subject: `Your ${sectionLabel} was updated`,
    html,
    logLabel: `Profile change confirmation to ${firstName} (${to})`,
  });
};

const sendProfileChangeAdminEmail = async ({
  to,
  recipientFirstName,
  employeeName,
  sectionLabel,
  employeeId,
}) => {
  const html = buildSimpleEmailHtml({
    heading: "Profile updated",
    intro: `Hi ${recipientFirstName || "there"}, ${employeeName} updated their ${sectionLabel}.`,
    ctaButton: employeeId
      ? {
          label: "View their details",
          url: buildLoginRedirectUrl(`/admin/users/${employeeId}/details`),
        }
      : null,
  });

  return sendMail({
    to,
    subject: `${employeeName} updated their ${sectionLabel}`,
    html,
    logLabel: `Profile change FYI (${employeeName}) to ${to}`,
  });
};

// ---------- Reimbursement notifications ----------

const reimbursementPath = (viewerRole, claimId) =>
  viewerRole === "MANAGER"
    ? `/manager/reimbursements?claimId=${claimId}`
    : `/admin/reimbursements?claimId=${claimId}`;

const sendReimbursementSubmittedEmail = async ({
  to,
  recipientFirstName,
  claimantName,
  subject,
  description,
  amount,
  fileCount,
  claimId,
  viewerRole,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "New reimbursement claim",
    intro: `Hi ${recipientFirstName || "there"}, ${claimantName} has submitted a reimbursement claim for your review.`,
    detailsRows: [
      ["Subject", subject],
      ["Amount", amount],
      ["Description", description],
      ["Attachments", `${fileCount} file${fileCount === 1 ? "" : "s"}`],
    ],
    ctaButton: claimId
      ? {
          label: "Review this claim",
          url: buildLoginRedirectUrl(reimbursementPath(viewerRole, claimId)),
        }
      : null,
    footerNote: "Log in to Employee Portal to approve or reject this claim.",
  });

  return sendMail({
    to,
    subject: `Reimbursement claim from ${claimantName}`,
    html,
    logLabel: `Reimbursement submitted by ${claimantName} to ${to}`,
  });
};

const sendReimbursementDecisionEmail = async ({
  to,
  employeeFirstName,
  subject,
  amount,
  status,
  decidedByName,
  remarks,
  claimId,
}) => {
  const isApproved = status === "APPROVED";
  const html = buildLeaveEmailHtml({
    heading: isApproved
      ? "Reimbursement claim approved"
      : "Reimbursement claim rejected",
    intro: `Hi ${employeeFirstName || "there"}, your reimbursement claim has been ${
      isApproved ? "approved" : "rejected"
    } by ${decidedByName}.`,
    detailsRows: [
      ["Subject", subject],
      ["Amount", amount],
      ...(remarks ? [[isApproved ? "Note" : "Reason", remarks]] : []),
    ],
    ctaButton: claimId
      ? {
          label: "View this claim",
          url: buildLoginRedirectUrl(`/reimbursements?claimId=${claimId}`),
        }
      : null,
  });

  return sendMail({
    to,
    subject: `Your reimbursement claim was ${isApproved ? "approved" : "rejected"}`,
    html,
    logLabel: `Reimbursement ${status} for ${employeeFirstName}`,
  });
};

const sendReimbursementCancelledEmail = async ({
  to,
  recipientFirstName,
  claimantName,
  subject,
  amount,
  claimId,
  viewerRole,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "Reimbursement claim cancelled",
    intro: `Hi ${recipientFirstName || "there"}, ${claimantName} has cancelled their pending reimbursement claim - no action needed.`,
    detailsRows: [
      ["Subject", subject],
      ["Amount", amount],
    ],
    ctaButton: claimId
      ? {
          label: "View in Employee Portal",
          url: buildLoginRedirectUrl(reimbursementPath(viewerRole, claimId)),
        }
      : null,
  });

  return sendMail({
    to,
    subject: `${claimantName} cancelled a reimbursement claim`,
    html,
    logLabel: `Reimbursement cancelled by ${claimantName} to ${to}`,
  });
};

const sendReimbursementLoggedEmail = async ({
  to,
  employeeFirstName,
  actorName,
  subject,
  amount,
  claimId,
}) => {
  const html = buildLeaveEmailHtml({
    heading: "Reimbursement claim logged for you",
    intro: `Hi ${employeeFirstName || "there"}, ${actorName} has logged and approved a reimbursement claim on your behalf.`,
    detailsRows: [
      ["Subject", subject],
      ["Amount", amount],
    ],
    ctaButton: claimId
      ? {
          label: "View this claim",
          url: buildLoginRedirectUrl(`/reimbursements?claimId=${claimId}`),
        }
      : null,
    footerNote: "Log in to Employee Portal to see it in your history.",
  });

  return sendMail({
    to,
    subject: "A reimbursement claim was logged for you",
    html,
    logLabel: `Reimbursement logged for ${employeeFirstName} by ${actorName}`,
  });
};

// Sends the employee a link to their generated payslip PDF (the file itself
// lives on public S3 with an unguessable key). Our mail pipeline can't carry
// attachments, so the payslip travels as a download button.
const sendPayslipEmail = async ({
  to,
  firstName,
  periodLabel,
  grossPay,
  grossDeductions,
  netPay,
  downloadUrl,
}) => {
  const money = (n) =>
    `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const html = `
  <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #1f2937;">
    <h2 style="margin-bottom: 8px;">Your payslip for ${periodLabel}</h2>
    <p>Hi ${firstName || "there"}, your payslip for ${periodLabel} is ready.</p>
    <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
      <tr>
        <td style="padding: 6px 0; color: #6b7280; font-size: 13px; width: 160px;">Gross pay</td>
        <td style="padding: 6px 0; font-size: 14px; font-weight: 600;">${money(grossPay)}</td>
      </tr>
      <tr>
        <td style="padding: 6px 0; color: #6b7280; font-size: 13px;">Total deductions</td>
        <td style="padding: 6px 0; font-size: 14px; font-weight: 600;">${money(grossDeductions)}</td>
      </tr>
      <tr>
        <td style="padding: 6px 0; color: #6b7280; font-size: 13px;">Net pay</td>
        <td style="padding: 6px 0; font-size: 15px; font-weight: 700;">${money(netPay)}</td>
      </tr>
    </table>
    <a href="${downloadUrl}" style="display: inline-block; background: #6d28a8; color: #fff; text-decoration: none; padding: 11px 22px; border-radius: 6px; font-size: 14px; font-weight: 600;">Download payslip (PDF)</a>
    <p style="margin-top: 28px; color: #6b7280; font-size: 13px;">Employee Portal &middot; Aakrin Consulting Services</p>
  </div>`;

  return sendMail({
    to,
    subject: `Your payslip - ${periodLabel}`,
    html,
    logLabel: `Payslip (${periodLabel}) emailed to ${firstName} (${to})`,
  });
};

module.exports = {
  sendOtpEmail,
  sendPayslipEmail,

  sendLeaveSubmittedEmail,
  sendManagerOnLeaveNoticeEmail,
  sendLeaveDecisionEmail,
  sendLeaveCancelledEmail,
  sendBirthdayEmployeeEmail,
  sendBirthdayManagerNoticeEmail,
  sendAdminBirthdayBroadcastEmail,
  sendAnniversaryEmployeeEmail,
  sendAnniversaryManagerNoticeEmail,
  sendTimesheetSubmittedEmail,
  sendTimesheetDecisionEmail,
  sendResignationSubmittedEmail,
  sendResignationDecisionEmail,
  sendResignationWithdrawnEmail,
  sendExitNotificationEmail,
  sendAdminAccessRemovedEmail,
  sendAdminAccessGrantedEmail,
  sendWfhSubmittedEmail,
  sendWfhDecisionEmail,
  sendWfhWithdrawnEmail,
  sendTimesheetLoggedEmail,
  sendTimesheetReminderEmail,
  sendSalaryStructureUpdatedEmail,
  sendLeavePolicyChangedEmail,
  sendProjectChangedEmail,
  sendProfileChangeEmployeeEmail,
  sendProfileChangeAdminEmail,
  sendReimbursementSubmittedEmail,
  sendReimbursementDecisionEmail,
  sendReimbursementCancelledEmail,
  sendReimbursementLoggedEmail,
};
