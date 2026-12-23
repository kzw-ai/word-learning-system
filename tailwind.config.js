/** @type {import('tailwindcss').Config} */
module.exports = {
  // 悬停样式只在有鼠标的设备上生效：触屏点过以后浏览器会一直当它「悬停着」，按钮和列表行就停在按下的颜色
  future: { hoverOnlyWhenSupported: true },
    darkMode: ["class"],
    content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    // src/ 里也有界面（换号提示层在 src/context/LearningContext.tsx）：不扫的话它独有的类不生成，提示层没有层级、被页面盖住
    "./src/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
  	extend: {
  		// 矮屏（iPhone SE 这类，Safari 里可见高度不到 700px）：练习页、学习页换成紧凑排版，不用滚动就放得下
  		// 高屏手机（可见高度 ≥ 760px，如 iPhone Pro Max、Pixel 7）：手写框大一号，用上多出来的高度
  		// 高屏（桌面浏览器等，可见高度 ≥ 860px）：才放得下自评页顶上的学习统计栏
  		// 电脑和平板（宽 ≥ 768px；高 ≥ 500px 把横过来的手机排除在外）：和手机上同一个样子（单栏、同样的顺序），加宽到 600px，字和按钮大一号
  		// 横过来的手机（高不到 500px）：填字题左右两栏。宽不到 480px 的不算（上下分屏的手机宽也大于高）：两栏放不下，按钮会伸到屏幕外
  		// 用鼠标或触控板的设备：显示快捷键说明
  		// 笔记本（电脑里可见高度 ≤ 820px 的，13、14 寸笔记本的浏览器多在这个范围）：间距收紧，一道题连同 Check 不用滚动就放得下。
  		// snug（电脑里 ≤ 960px 的）：只有自评页用，五个选项要一屏放得下。
  		// 再高的窗口按平常的间距排：以前到 900px 都收紧，内容挤在上面、下面空着两三百像素
  		// 后写的优先：笔记本可能同时符合 short 和 desk，按 desk、snug、laptop 排
  		// 窄屏（320px 宽，iPhone SE 第一代、开了放大显示的手机）：顶栏、步骤名收紧，不挤在一起。
  		// 有这种自定义断点时 max-[…] 写法不生效，所以单独起名
  		screens: {
  			narrow: { raw: '(max-width: 359px)' },
  			short: { raw: '(max-height: 700px)' },
  			roomy: { raw: '(min-height: 760px)' },
  			tall: { raw: '(min-height: 860px)' },
  			flat: { raw: '(orientation: landscape) and (max-height: 499px) and (min-width: 480px)' },
  			desk: { raw: '(min-width: 768px) and (min-height: 500px)' },
  			snug: { raw: '(min-width: 768px) and (min-height: 500px) and (max-height: 960px)' },
  			laptop: { raw: '(min-width: 768px) and (min-height: 500px) and (max-height: 820px)' },
  			mouse: { raw: '(hover: hover) and (pointer: fine)' }
  		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)'
  		},
  		// 大字显示的汉字（单词、单字、书写对照）：霞鹜文楷，字形和笔顺动画一致（见 styles/hanzi-font.css）。
  		// 只有一种粗细，不要加粗。句子、选项、小字用系统黑体
  		fontFamily: { hanzi: ['WordKai', '"Kaiti SC"', 'STKaiti', 'KaiTi', 'serif'] },
  		colors: {
  			// 和 App 同一套颜色（App 仓库分支 feat/react-native 的 mobile/src/theme.ts，改了要两边一起改）。一种颜色只表示一种意思：
  			// tint 蓝 = 这一页的主要操作、内容里能点的东西；green = 答对；red = 答错；amber = 待重做；warm 暖橙 = 成就。
  			// 导航、步骤条、分组图标只用黑灰；汉字、拼音、释义也是黑灰
  			ios: {
  				bg: '#f2f2f7',
  				surface: '#ffffff',
  				label: '#111114',
  				// App 是 #6c6c72；网页深一点点：放在浅灰底（fill）上的选项字母、词性标签才够 4.5 的对比度
  				secondary: '#67676d',
  				tertiary: '#a1a1a8',
  				separator: '#e3e3e8',
  				fill: '#e9e9ee',
  				pinyin: '#3a3a40',
  				tint: '#2563eb',
  				'tint-pressed': '#1d4ed8',
  				'tint-bg': '#eaf1ff',
  				green: '#1b8259',
  				'green-bar': '#219167',
  				'green-bg': '#e8f6f0',
  				// App 是 #d44842；网页深一点：删号这类红字在白底、浅灰底上都够 4.5 的对比度
  				red: '#c63b35',
  				'red-bg': '#fdeeed',
  				'amber-bar': '#c2701a',
  				warm: '#f97316'
  			},
  			background: 'hsl(var(--background))',
  			foreground: 'hsl(var(--foreground))',
  			card: {
  				DEFAULT: 'hsl(var(--card))',
  				foreground: 'hsl(var(--card-foreground))'
  			},
  			popover: {
  				DEFAULT: 'hsl(var(--popover))',
  				foreground: 'hsl(var(--popover-foreground))'
  			},
  			primary: {
  				DEFAULT: 'hsl(var(--primary))',
  				foreground: 'hsl(var(--primary-foreground))'
  			},
  			secondary: {
  				DEFAULT: 'hsl(var(--secondary))',
  				foreground: 'hsl(var(--secondary-foreground))'
  			},
  			muted: {
  				DEFAULT: 'hsl(var(--muted))',
  				foreground: 'hsl(var(--muted-foreground))'
  			},
  			accent: {
  				DEFAULT: 'hsl(var(--accent))',
  				foreground: 'hsl(var(--accent-foreground))'
  			},
  			destructive: {
  				DEFAULT: 'hsl(var(--destructive))',
  				foreground: 'hsl(var(--destructive-foreground))'
  			},
  			border: 'hsl(var(--border))',
  			input: 'hsl(var(--input))',
  			ring: 'hsl(var(--ring))',
  			chart: {
  				'1': 'hsl(var(--chart-1))',
  				'2': 'hsl(var(--chart-2))',
  				'3': 'hsl(var(--chart-3))',
  				'4': 'hsl(var(--chart-4))',
  				'5': 'hsl(var(--chart-5))'
  			}
  		}
  	}
  },
  plugins: [require("tailwindcss-animate")],
};