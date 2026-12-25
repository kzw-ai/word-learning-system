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
  		// 断点只看手机的几种情况；电脑和平板上整个应用装在一个手机大小的面板里（styles/globals.css 的 .app-shell），里面的排版和手机一样，
  		// 所以没有「电脑上加宽、加大」这一套。面板比窗口矮一截，short / roomy 在电脑上按窗口高度换算过。
  		// short 矮屏（iPhone SE 这类，Safari 里可见高度不到 700px）：收紧间距，不用滚动就放得下
  		// roomy 高屏手机（可见高度 ≥ 760px）：图形、手写格大一号
  		// flat 横过来的手机（高不到 500px；宽不到 480px 的上下分屏不算）：左右两栏
  		// narrow 窄屏（320px 宽，或开了放大显示的手机）
  		// shell 装进面板的时候（电脑、平板）；mouse 用鼠标或触控板：显示快捷键说明
  		// 有这种自定义断点时 max-[…] 写法不生效，所以单独起名
  		screens: {
  			narrow: { raw: '(max-width: 359px)' },
  			short: { raw: '(max-width: 599px) and (max-height: 700px), (max-height: 499px), (min-width: 600px) and (max-height: 732px)' },
  			roomy: { raw: '(max-width: 599px) and (min-height: 760px), (min-width: 600px) and (min-height: 792px)' },
  			flat: { raw: '(orientation: landscape) and (max-height: 499px) and (min-width: 480px)' },
  			shell: { raw: '(min-width: 600px) and (min-height: 500px)' },
  			mouse: { raw: '(hover: hover) and (pointer: fine)' }
  		},
  		// 字号只用这几档（都带行高、字重）：大标题 title、放大的释义和句子翻译 headline、引导语 lead、正文 body、次要说明 note、标签 cap
  		fontSize: {
  			display: ['34px', { lineHeight: '1.12', letterSpacing: '-0.035em', fontWeight: '700' }],
  			title: ['28px', { lineHeight: '1.2', letterSpacing: '-0.03em', fontWeight: '700' }],
  			headline: ['22px', { lineHeight: '1.3', letterSpacing: '-0.022em', fontWeight: '700' }],
  			lead: ['19px', { lineHeight: '1.4', letterSpacing: '-0.012em' }],
  			body: ['17px', { lineHeight: '1.45', letterSpacing: '-0.01em' }],
  			note: ['15px', { lineHeight: '1.4', letterSpacing: '-0.005em' }],
  			cap: ['13px', { lineHeight: '1.3' }]
  		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)',
  			// 画板 24、画板里的词块和选项 20、行内小块 14
  			panel: '24px',
  			tile: '20px',
  			chip: '14px'
  		},
  		// sans 界面英文和拼音：WordSans（由 Lexend 改，拼音字母齐全，见 styles/ui-font.css），各平台一个样子。
  		// zh 认读的汉字（标题里夹的词、词块、选项、句子、列表）：系统黑体，和手机、路牌、菜单上看到的一样，字重 500 或 600。
  		// hanzi 看字形、学写字的大字（田字格里的词和单字、笔顺、书写对照，56px 以上）：霞鹜文楷，只有一种粗细，不要加粗（见 styles/hanzi-font.css）
  		fontFamily: {
  			sans: ['WordSans', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', '"Helvetica Neue"', '"PingFang SC"', '"Hiragino Sans GB"', '"Microsoft YaHei"', '"Noto Sans SC"', 'Arial', 'sans-serif'],
  			zh: ['"PingFang SC"', '"Hiragino Sans GB"', '"Microsoft YaHei"', '"Noto Sans SC"', '"Noto Sans CJK SC"', 'WordSans', 'sans-serif'],
  			 hanzi: ['WordKai', '"Kaiti SC"', 'STKaiti', 'KaiTi', 'serif'] },
  		colors: {
  			// 和 App 同一套颜色（App 仓库分支 feat/react-native 的 mobile/src/theme.ts，改了要两边一起改）。灰都带一点蓝，和主色一家。
  			// 一种颜色只表示一种意思：tint 蓝 = 能点的操作、正在学的这个词（蓝底托着的田字格、蓝圈）；
  			// green = 答对；red = 答错；amber = 待重做；warm 暖橙 = 成就。汉字一律用 label，不染色（染了色认得更慢），颜色只放在底、圈、勾叉上
  			ios: {
  				surface: '#ffffff', // 页面底、画板里的白块
  				bg: '#eff2fa', // 画板
  				fill: '#e2e7f3', // 没到的进度、禁用的按钮
  				separator: '#dfe4f0',
  				edge: '#cfd6e8', // 选项这类白底按钮的描边和厚底边
  				label: '#0e1433',
  				pinyin: '#3a4263',
  				secondary: '#5a6180',
  				tertiary: '#767e96',
  				tint: '#2347e5',
  				'tint-pressed': '#1a37bd',
  				'tint-soft': '#a9b9fb', // 做过的步骤
  				'tint-bg': '#d8e1ff',
  				green: '#0d7a4e',
  				'green-bar': '#17a36b',
  				'green-bg': '#dcf6e8',
  				red: '#c4282f',
  				'red-bg': '#ffe8e8',
  				'amber-bar': '#c2701a',
  				warm: '#f97316',
  				stage: '#dbe1f0' // 电脑上面板外面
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