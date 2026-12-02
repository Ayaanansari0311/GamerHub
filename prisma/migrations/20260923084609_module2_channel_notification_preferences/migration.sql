-- CreateEnum
CREATE TYPE "ChannelNotificationLevel" AS ENUM ('SERVER_DEFAULT', 'ALL_MESSAGES', 'MENTIONS_ONLY', 'NOTHING');

-- CreateTable
CREATE TABLE "channel_notification_preferences" (
    "id" UUID NOT NULL,
    "level" "ChannelNotificationLevel" NOT NULL DEFAULT 'SERVER_DEFAULT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "memberId" UUID NOT NULL,
    "channelId" UUID NOT NULL,

    CONSTRAINT "channel_notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "channel_notification_preferences_memberId_idx" ON "channel_notification_preferences"("memberId");

-- CreateIndex
CREATE INDEX "channel_notification_preferences_channelId_idx" ON "channel_notification_preferences"("channelId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_notification_preferences_memberId_channelId_key" ON "channel_notification_preferences"("memberId", "channelId");

-- AddForeignKey
ALTER TABLE "channel_notification_preferences" ADD CONSTRAINT "channel_notification_preferences_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "server_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_notification_preferences" ADD CONSTRAINT "channel_notification_preferences_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
