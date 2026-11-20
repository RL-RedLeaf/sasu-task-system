<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { message } from '@/composables/feedback';
import { labelOf } from '@sasu/shared';
import type { FormInstance } from 'ant-design-vue';
import type { Rule } from 'ant-design-vue/es/form';
import { useAuthStore } from '@/stores/auth';
import { authApi } from '@/api/auth';
import { NormalizedError } from '@/api/http';
import { passwordChangeVisible } from '@/auth/login';
import PageHeader from '@/components/PageHeader.vue';

const auth = useAuthStore();
const canChangePassword = computed(() => passwordChangeVisible(auth.user));
const formRef = ref<FormInstance>();
const loading = ref(false);
const form = reactive({ oldPassword: '', newPassword: '', confirm: '' });

const rules: Record<string, Rule[]> = {
  oldPassword: [{ required: true, message: '请输入当前密码', trigger: 'blur' }],
  newPassword: [
    { required: true, message: '请输入新密码', trigger: 'blur' },
    {
      validator: (_r, value: string, cb) => {
        if (value && (value.length < 8 || !/[a-zA-Z]/.test(value) || !/\d/.test(value))) {
          cb('至少 8 位，且需同时包含字母和数字');
        } else cb();
      },
      trigger: 'blur',
    },
  ],
  confirm: [
    {
      validator: (_r, value: string, cb) => {
        if (value !== form.newPassword) cb('两次输入的密码不一致');
        else cb();
      },
      trigger: 'blur',
    },
  ],
};

async function onSubmit(): Promise<void> {
  await formRef.value?.validate();
  loading.value = true;
  try {
    await authApi.changePassword(form.oldPassword, form.newPassword);
    message.success('密码修改成功，请重新登录');
    const username = auth.user?.username;
    auth.reset();
    if (username) await auth.login(username, form.newPassword);
  } catch (error) {
    const err = error as NormalizedError;
    message.error(err.friendlyMessage ?? '修改失败');
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <PageHeader title="个人中心" />
  <a-row :gutter="16">
    <a-col :span="10">
      <a-card class="block" title="我的资料">
        <div class="row"><span>姓名</span><b>{{ auth.user?.name }}</b></div>
        <div class="row">
          <span>{{ auth.user?.sso ? '统一认证' : '学号' }}</span>
          <b>{{ auth.user?.sso ? '已绑定' : auth.user?.username }}</b>
        </div>
        <div class="row"><span>角色</span><b>{{ labelOf.role(auth.user?.role) }}</b></div>
        <p class="tip">如需修改姓名、班级等信息，请联系管理员。</p>
      </a-card>
    </a-col>
    <a-col v-if="canChangePassword" :span="14">
      <a-card class="block" title="修改密码">
        <a-form ref="formRef" :model="form" :rules="rules" layout="vertical" @submit.prevent="onSubmit">
          <a-form-item label="当前密码" name="oldPassword">
            <a-input-password v-model:value="form.oldPassword" autocomplete="current-password" />
          </a-form-item>
          <a-form-item label="新密码（≥8 位，含字母和数字）" name="newPassword">
            <a-input-password v-model:value="form.newPassword" autocomplete="new-password" />
          </a-form-item>
          <a-form-item label="确认新密码" name="confirm">
            <a-input-password v-model:value="form.confirm" autocomplete="new-password" />
          </a-form-item>
          <a-button type="primary" html-type="submit" :loading="loading" @click="onSubmit">修改密码</a-button>
        </a-form>
      </a-card>
    </a-col>
    <a-col v-else :span="14">
      <a-card class="block" title="密码管理">
        <p class="tip">统一身份认证账号请在通行证修改密码，本站不保存教师/管理员密码。</p>
      </a-card>
    </a-col>
  </a-row>
</template>

<style scoped>
.block {
  border-radius: var(--sasu-radius-base);
  box-shadow: var(--sasu-shadow-card);
}
.row {
  display: flex;
  justify-content: space-between;
  padding: 6px 0;
}
.tip {
  color: var(--sasu-text-secondary);
  font-size: 12px;
}
</style>
