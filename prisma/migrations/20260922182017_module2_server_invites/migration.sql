-- CreateTable
CREATE TABLE "server_invites" (
    "id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "serverId" UUID NOT NULL,
    "createdById" UUID NOT NULL,

    CONSTRAINT "server_invites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "server_invites_code_key" ON "server_invites"("code");

-- CreateIndex
CREATE INDEX "server_invites_serverId_idx" ON "server_invites"("serverId");

-- CreateIndex
CREATE INDEX "server_invites_createdById_idx" ON "server_invites"("createdById");

-- AddForeignKey
ALTER TABLE "server_invites" ADD CONSTRAINT "server_invites_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "server_invites" ADD CONSTRAINT "server_invites_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
