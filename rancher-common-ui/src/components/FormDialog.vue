<script setup lang="ts">
// Common.UI FormDialog: every action that asks for input and every edit opens in a modal.
// Escape and Cancel close it; a failed submit keeps the input and shows the error inside.
import { ref } from 'vue';
import Modal from './Modal.vue';
const props = withDefaults(defineProps<{ title: string; submitLabel?: string; danger?: boolean; busy?: boolean; error?: string; onSubmit?: (form: HTMLFormElement) => unknown }>(), { submitLabel: 'Save', danger: false, busy: false, error: '' });
const emit = defineEmits<{ close: [] }>();
const pending = ref(false);
const formId = `rcui-form-${Math.random().toString(36).slice(2, 10)}`;
async function submit(event: Event) {
  const form = event.currentTarget as HTMLFormElement; pending.value = true;
  try { await props.onSubmit?.(form); } catch { /* the caller shows the error; the dialog stays open */ } finally { pending.value = false; }
}
</script>
<template>
  <Modal :title="title" @close="!(busy || pending) && emit('close')">
    <form :id="formId" class="rcui-form-dialog" @submit.prevent="submit"><slot /></form>
    <p v-if="error" class="rcui-form-dialog-error" role="alert">{{ error }}</p>
    <template #actions>
      <button type="submit" :form="formId" :class="{ 'rcui-danger': danger }" :disabled="busy || pending" :aria-busy="busy || pending">{{ submitLabel }}</button>
      <button type="button" class="rcui-secondary" :disabled="busy || pending" @click="emit('close')">Cancel</button>
    </template>
  </Modal>
</template>
