export const APP_TITLE = 'model-hub';

export interface NavItem {
  href: string;
  label: string;
}

export const NAV_ITEMS: NavItem[] = [
  { href: '/portal', label: '门户' },
  { href: '/providers', label: '厂商' },
  { href: '/models', label: '模型' },
  { href: '/projects', label: '项目' },
  { href: '/users', label: '用户' },
  { href: '/orgs', label: '组织' },
  { href: '/assignments', label: '分配' },
  { href: '/knowledge', label: '知识库' },
  { href: '/costs', label: '成本' },
  { href: '/billing', label: '账单' },
];
