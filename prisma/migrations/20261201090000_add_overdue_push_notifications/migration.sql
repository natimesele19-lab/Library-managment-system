CREATE TABLE "OverduePushNotification" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "loanId" TEXT NOT NULL,
    "reminderDay" TEXT NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OverduePushNotification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OverduePushNotification_loanId_reminderDay_dueDate_key"
    ON "OverduePushNotification"("loanId", "reminderDay", "dueDate");
CREATE INDEX "OverduePushNotification_tenantId_reminderDay_idx"
    ON "OverduePushNotification"("tenantId", "reminderDay");

ALTER TABLE "OverduePushNotification"
    ADD CONSTRAINT "OverduePushNotification_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OverduePushNotification"
    ADD CONSTRAINT "OverduePushNotification_loanId_fkey"
    FOREIGN KEY ("loanId") REFERENCES "Loan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
