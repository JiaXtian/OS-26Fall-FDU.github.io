import { defineConfig, type DefaultTheme } from 'vitepress'

export const zh = defineConfig({
  lang: 'zh-CN',
  description: '复旦大学 2026 年秋季操作系统课程实验',

  themeConfig: {
    nav: nav(),

    sidebar: sidebarGuide(),

    editLink: {
      pattern: 'https://github.com/JiaXtian/OS-26Fall-FDU.github.io/edit/main/docs/:path',
      text: '在 GitHub 上编辑此页面'
    },

    docFooter: {
      prev: '上一页',
      next: '下一页'
    },

    outline: {
      label: '页面导航'
    },

    lastUpdated: {
      text: '最后更新于',
      formatOptions: {
        dateStyle: 'short',
        timeStyle: 'medium'
      }
    },

    langMenuLabel: '多语言',
    returnToTopLabel: '回到顶部',
    sidebarMenuLabel: '菜单',
    darkModeSwitchLabel: '主题',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式'
  }
})

function nav(): DefaultTheme.NavItem[] {
  return [
    { text: '首页', link: '/' },
    { text: 'Lab0', link: '/lab/lab0' },
    { text: 'Lab1', link: '/lab/lab1' },
    { text: 'Lab2', link: '/lab/lab2' },
    { text: 'Lab3', link: '/lab/lab3' },
    { text: 'Lab4', link: '/lab/lab4' },
    { text: 'Lab5', link: '/lab/lab5' },
    { text: 'Lab6', link: '/lab/lab6' }
  ]
}

function sidebarGuide(): DefaultTheme.Sidebar {
  return [
    { text: '首页', link: '/' },
    { text: '已发布实验', items: [
      { text: 'Lab 0: Booting', link: '/lab/lab0' },
      { text: 'Lab 1: Memory Allocator', link: '/lab/lab1' },
      { text: 'Lab 2: Process (Kernel Part)', link: '/lab/lab2' },
      { text: 'Lab 3: Process (User Part)', link: '/lab/lab3' },
      { text: 'Lab 4: VirtIO Driver', link: '/lab/lab4' },
      { text: 'Lab 5: Logging File System', link: '/lab/lab5' },
      { text: 'Lab 6: Inode-based File System', link: '/lab/lab6' },
    ] },
  ]
}
