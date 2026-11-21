-- 站点本地 SSO 授权名单：Keycloak 只认证（sub=person_id），准入与角色由本表决定（PRD v0.8）。
-- 仅新增表/索引，不改 users 既有字段。

-- CreateTable
CREATE TABLE `sso_access` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `person_id` VARCHAR(64) NOT NULL,
    `role` ENUM('TEACHER', 'ADMIN') NOT NULL,
    `status` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE',
    `note` VARCHAR(255) NULL,
    `created_by` BIGINT NULL,
    `updated_by` BIGINT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `sso_access_person_id_key`(`person_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
