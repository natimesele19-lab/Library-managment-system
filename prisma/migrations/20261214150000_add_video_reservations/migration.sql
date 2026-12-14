CREATE TYPE "VideoReservationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED', 'CANCELLED');

CREATE TABLE "GradeSection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "grade" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GradeSection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "VideoReservation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "teacherId" TEXT NOT NULL,
    "videoTitle" TEXT NOT NULL,
    "videoUrl" TEXT,
    "grade" INTEGER NOT NULL,
    "sectionId" TEXT,
    "sectionName" TEXT,
    "ethiopianDate" TEXT NOT NULL,
    "period" INTEGER NOT NULL,
    "status" "VideoReservationStatus" NOT NULL DEFAULT 'PENDING',
    "rejectionReason" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VideoReservation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GradeSection_tenantId_grade_name_key" ON "GradeSection"("tenantId", "grade", "name");
CREATE INDEX "GradeSection_tenantId_grade_isActive_idx" ON "GradeSection"("tenantId", "grade", "isActive");
CREATE INDEX "VideoReservation_slot_status_idx" ON "VideoReservation"("tenantId", "ethiopianDate", "grade", "period", "status");
CREATE INDEX "VideoReservation_tenantId_teacherId_createdAt_idx" ON "VideoReservation"("tenantId", "teacherId", "createdAt");
CREATE INDEX "VideoReservation_tenantId_status_idx" ON "VideoReservation"("tenantId", "status");
CREATE INDEX "VideoReservation_sectionId_idx" ON "VideoReservation"("sectionId");

ALTER TABLE "GradeSection" ADD CONSTRAINT "GradeSection_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VideoReservation" ADD CONSTRAINT "VideoReservation_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VideoReservation" ADD CONSTRAINT "VideoReservation_teacherId_fkey"
    FOREIGN KEY ("teacherId") REFERENCES "Patron"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VideoReservation" ADD CONSTRAINT "VideoReservation_sectionId_fkey"
    FOREIGN KEY ("sectionId") REFERENCES "GradeSection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VideoReservation" ADD CONSTRAINT "VideoReservation_reviewedById_fkey"
    FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
