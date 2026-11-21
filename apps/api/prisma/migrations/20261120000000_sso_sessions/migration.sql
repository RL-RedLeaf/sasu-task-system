-- AlterTable：仅新增 SSO 映射列，不改写既有账号数据
ALTER TABLE `users` ADD COLUMN `sasu_person_id` VARCHAR(64) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `users_sasu_person_id_key` ON `users`(`sasu_person_id`);

-- CreateTable
CREATE TABLE `sso_sessions` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `sid` VARCHAR(128) NOT NULL,
    `user_id` BIGINT NOT NULL,
    `id_token_encrypted` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NOT NULL,
    `revoked_at` DATETIME(3) NULL,
    `last_seen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `sso_sessions_sid_key`(`sid`),
    INDEX `sso_sessions_user_id_revoked_at_idx`(`user_id`, `revoked_at`),
    INDEX `sso_sessions_expires_at_idx`(`expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sso_logout_jtis` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `jti` VARCHAR(255) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `sso_logout_jtis_jti_key`(`jti`),
    INDEX `sso_logout_jtis_expires_at_idx`(`expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sso_sessions` ADD CONSTRAINT `sso_sessions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
