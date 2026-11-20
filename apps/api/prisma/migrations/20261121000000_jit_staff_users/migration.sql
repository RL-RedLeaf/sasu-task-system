-- JIT 教师的 username 使用 Keycloak person_id（UUID，36 字符），扩到 64。
ALTER TABLE `users` MODIFY `username` VARCHAR(64) NOT NULL;

-- 本地登录尝试同样记录登录名，避免 36 字符 UUID 触发写入失败。
ALTER TABLE `login_attempts` MODIFY `username` VARCHAR(64) NOT NULL;
