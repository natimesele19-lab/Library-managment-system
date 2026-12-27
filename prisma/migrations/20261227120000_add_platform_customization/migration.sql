CREATE TABLE "PlatformCustomization" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "palette" TEXT NOT NULL DEFAULT 'forest',
    "fontScale" TEXT NOT NULL DEFAULT 'normal',
    "defaultPlan" TEXT NOT NULL DEFAULT 'standard',
    "maxBooks" INTEGER NOT NULL DEFAULT 1000,
    "maxMembers" INTEGER NOT NULL DEFAULT 500,
    "maxStorageMb" INTEGER NOT NULL DEFAULT 5120,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformCustomization_pkey" PRIMARY KEY ("id")
);
