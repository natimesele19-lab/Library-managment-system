import "dotenv/config";
import nodemailer, { type Transporter } from "nodemailer";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { getOperationsSettings, isWithinQuietHours } from "./operations-settings.js";
import { sendSms } from "./sms.js";

let transporter: Transporter | null = null;
let hasWarnedAboutMissingSmtp = false;

function getTransporter(): Transporter | null {
  const host = process.env.SMTP_HOST?.trim();
  if (!host) {
    if (!hasWarnedAboutMissingSmtp) {
      console.warn("Overdue email reminders are disabled: configure SMTP_HOST and EMAIL_FROM.");
      hasWarnedAboutMissingSmtp = true;
    }
    return null;
  }
  if (transporter) return transporter;

  const port = Number(process.env.SMTP_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SMTP_PORT must be a valid TCP port.");
  const secure = process.env.SMTP_SECURE === "true";
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASSWORD;
  if (Boolean(user) !== Boolean(pass)) throw new Error("Configure both SMTP_USER and SMTP_PASSWORD, or neither.");

  transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    ...(user && pass ? { auth: { user, pass } } : {}),
  });
  return transporter;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]!);
}

export async function sendDailyOverdueReminders(schoolId: string) {
  const settings = await getOperationsSettings(schoolId);
  if (!settings.overdueAlerts || isWithinQuietHours(settings)) return { sent: 0, skipped: 0 };
  const mailer = settings.emailNotifications ? getTransporter() : null;
  const canSendSms = settings.smsNotifications;
  if (!mailer && !canSendSms) return { sent: 0, skipped: 0 };
  const now = new Date();
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  const reminderDay = today.toISOString().slice(0, 10);
  const reminderCutoff = new Date(today);
  reminderCutoff.setUTCDate(reminderCutoff.getUTCDate() - settings.gracePeriodDays);
  const items = await prisma.loanItem.findMany({
    where: {
      tenantId: schoolId,
      returnedAt: null,
      loan: { tenantId: schoolId, status: "ACTIVE", dueDate: { lt: reminderCutoff }, patron: { tenantId: schoolId, active: true } },
      reminders: { none: { reminderDay } },
    },
    include: {
      book: { select: { title: true } },
      examSheet: { select: { title: true } },
      loan: { include: { patron: { select: { id: true, name: true, email: true, phone: true } } } },
    },
    orderBy: [{ loan: { patronId: "asc" } }, { loan: { dueDate: "asc" } }],
  });

  const recipients = new Map<string, typeof items>();
  for (const item of items) {
    const group = recipients.get(item.loan.patron.id) || [];
    group.push(item);
    recipients.set(item.loan.patron.id, group);
  }

  const sender = mailer ? process.env.EMAIL_FROM?.trim() : undefined;
  if (mailer && !sender) throw new Error("EMAIL_FROM is required when SMTP_HOST is configured.");
  let sent = 0;
  let skipped = 0;

  for (const borrowerItems of recipients.values()) {
    const patron = borrowerItems[0].loan.patron;
    const list = borrowerItems.map((item) => {
      const due = item.loan.dueDate.toISOString().slice(0, 10);
      const title = item.book?.title ?? item.examSheet?.title ?? "Unknown item";
      return `<li><strong>${escapeHtml(title)}</strong> — due ${due}</li>`;
    }).join("");
    const plainList = borrowerItems.map((item) => {
      const title = item.book?.title ?? item.examSheet?.title ?? "Unknown item";
      return `- ${title} (due ${item.loan.dueDate.toISOString().slice(0, 10)})`;
    }).join("\n");

    let delivered = false;
    if (mailer && sender) {
      const recipient = patron.email.trim();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
        try {
          await mailer.sendMail({
            from: sender,
            to: recipient,
            subject: "Library overdue book reminder",
            text: `Hello ${patron.name},\n\nThe following library books are overdue:\n${plainList}\n\nPlease contact the library to arrange their return.`,
            html: `<p>Hello ${escapeHtml(patron.name)},</p><p>The following library books are overdue:</p><ul>${list}</ul><p>Please contact the library to arrange their return.</p>`,
          });
          delivered = true;
        } catch {
          console.error("Overdue email reminder delivery failed.", { tenantId: schoolId });
        }
      }
    }
    if (canSendSms && patron.phone) {
      const smsItems = borrowerItems.map((item) => item.book?.title ?? item.examSheet?.title ?? "Library item").join(", ");
      const smsDelivered = await sendSms(patron.phone, `Library overdue reminder: ${smsItems}. Please contact your library.`);
      delivered = delivered || smsDelivered;
    }
    if (!delivered) {
      skipped += 1;
      continue;
    }
    try {
      await prisma.overdueReminder.createMany({
        data: borrowerItems.map((item) => ({ tenantId: schoolId, loanItemId: item.id, reminderDay })),
      });
      sent += 1;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        console.warn("Overdue reminders were already recorded for this tenant and day.", { tenantId: schoolId });
        continue;
      }
      console.error("Unable to record overdue reminder delivery.", { tenantId: schoolId });
      skipped += 1;
    }
  }

  if (sent || skipped) console.info(`Overdue reminder run complete: ${sent} sent, ${skipped} skipped.`);
  return { sent, skipped };
}
