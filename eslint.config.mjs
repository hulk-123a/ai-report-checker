import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

/**
 * 代码规范：ESLint 9 flat config。
 * - TypeScript 推荐规则集（typescript-eslint）
 * - React Hooks 规则（依赖数组、条件调用）
 * - 浏览器 / Node 两套全局环境分别声明
 */
export default tseslint.config(
  // 以 _ 开头的文件是本地临时验证脚本，不参与代码规范检查与提交
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**', '_*.mjs', '_*.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/consistent-type-imports': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // 中文排版中的全角空格是有意为之（如报告标题分隔）
      'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true, skipComments: true }],
    },
  },
  {
    files: ['*.mjs', 'server/**/*.mjs', 'scripts/**/*.{ts,mjs}', 'mcp-server/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'no-console': 'off',
      // 中文排版中的全角空格是有意为之
      'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true, skipComments: true }],
    },
  },
);
