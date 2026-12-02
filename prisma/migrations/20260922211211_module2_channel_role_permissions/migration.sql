-- CreateTable
CREATE TABLE "channel_role_permissions" (
    "id" UUID NOT NULL,
    "canView" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "channelId" UUID NOT NULL,
    "roleId" UUID NOT NULL,

    CONSTRAINT "channel_role_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "channel_role_permissions_channelId_idx" ON "channel_role_permissions"("channelId");

-- CreateIndex
CREATE INDEX "channel_role_permissions_roleId_idx" ON "channel_role_permissions"("roleId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_role_permissions_channelId_roleId_key" ON "channel_role_permissions"("channelId", "roleId");

-- AddForeignKey
ALTER TABLE "channel_role_permissions" ADD CONSTRAINT "channel_role_permissions_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_role_permissions" ADD CONSTRAINT "channel_role_permissions_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
