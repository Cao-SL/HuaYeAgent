import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '.claude/**',
      '**/out/**',
      '**/dist/**',
      '**/release/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/*.cjs',
      // 评测 fixture 是给模型改的“待修复代码”，故意含有 bug 和未用变量
      'evals/tasks/*/fixture/**',
      'evals/results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': 'allow-with-description' }],
    },
  },
  {
    files: ['**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
  },
  // 包边界：packages/* 不依赖 electron 与 apps
  {
    files: ['packages/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: ['electron'], patterns: ['@huaye/desktop', '@huaye/desktop/*', '**/apps/**'] },
      ],
    },
  },
  // shared 不依赖任何内部包
  {
    files: ['packages/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: ['electron'], patterns: ['@huaye/*'] }],
    },
  },
  // 工具实现必须走 ToolContext，不直接访问 fs / child_process
  {
    files: ['packages/tools/src/**/*.ts'],
    ignores: ['packages/tools/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: ['electron', 'fs', 'node:fs', 'fs/promises', 'node:fs/promises', 'child_process', 'node:child_process'] },
      ],
    },
  },
);
