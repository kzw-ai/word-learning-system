# 辅助脚本说明

## 📋 脚本列表

### 数据库相关
| 脚本名 | 功能 | 说明 |
|--------|------|------|
| `migrate_auth.py` | 认证数据库迁移 | 添加用户认证相关表和字段 |
| `migrate_database.py` | 数据库迁移 | 通用数据库结构更新 |

### 数据生成
| 脚本名 | 功能 | 说明 |
|--------|------|------|
| `generate_test_data.py` | 生成测试数据 | 创建测试用户和学习记录 |
| `simple_test_data.py` | 生成简单测试数据 | 快速创建基础测试数据 |
| `simulate_learning_records.js` | 模拟学习记录 | 前端学习记录模拟 |

### 数据导入
| 脚本名 | 功能 | 说明 |
|--------|------|------|
| `import_sample_materials.py` | 装上仓库里带的样例（100 个词） | 本地第一次用时跑，建库、导入一次完成；已经有正式素材、或者库里有别的词时什么都不动。样例由 `学习资料制作/工具/生成样例.py` 从正式素材里挑出来 |
| `import_hsk4_batches.py` | 导入三、四级词的批次 | 后端每次启动都会跑，一般不用手动跑；素材在 `data/learning_materials/hsk3/`、`hsk4/`，不提交 |
| `import_hsk12.py` | 导入 HSK 一、二级词 | 词、题、易混淆词进库，部件、带出的词写成 `data/` 下的两份清单，两种新题写到 `data/learning_materials/hsk12/词的题目.json`（含教材原句，不提交）；可以重复运行，只同步改过的，最后列出库里有、素材里没有的词，用法见文件开头。导入以后不能再跑分不清一、二级的旧版后端（见 `docs/core/开发文档.md`「一、二级和三、四级」） |

### 工具脚本
| 脚本名 | 功能 | 说明 |
|--------|------|------|
| `check_review_round.py` | 核对混合复习的新题 | 换了复习题素材、一、二级的释义或词库以后跑：逐词经真实接口取题，查选项规则、连词成句的词块拼音；三、四级和一、二级各查一份，一两分钟，不改原库 |
| `build_look_alikes.js` | 算手写题的形近字名单 | 写进去会被判成答案的别的字，生成 `src/lib/exercise/lookAlikes.json`。词表加了字、改了手写判分以后重跑（只读词库副本，五到八分钟），再用 `tests/handwriting/eval_grading.js` 看写对的、写成别的字的两个比例，用法见文件开头 |
| `build_close_characters.js` | 算放宽比例判手写时要一起比的字 | 笔画数一样、写得随意时和答案分不清的字，生成 `src/lib/exercise/closeCharacters.json`。词表加了字、改了 `src/lib/handwritingLoose.ts` 以后重跑（只读词库副本，约十分钟），再用 `tests/handwriting/eval_loose.js` 看写对的、写成别的字的比例；网页重新构建（要比的字放在答案的笔画文件里），App 那份 json 跟着换，再跑 App 的 `scripts/build_hanzi_subset.js` |
| `pdf_to_md.py` | PDF转Markdown | 将PDF文件转换为Markdown |
| `pdf_to_md_advanced.py` | PDF转Markdown（高级版） | 带更多选项的PDF转换 |

---

## 🚀 使用方法

### 数据库迁移脚本

#### migrate_auth.py - 认证系统迁移
**用途**: 为现有数据库添加用户认证功能

```bash
# 运行迁移
python scripts/migrate_auth.py
```

**功能**:
- ✅ 添加 `password_hash` 字段到 `user_profile` 表
- ✅ 添加 `email` 字段到 `user_profile` 表
- ✅ 创建 `user_session` 表
- ✅ 为现有用户设置默认密码

**输出示例**:
```
✅ 数据库迁移完成
✅ 为 51 个用户设置默认密码
```

---

#### migrate_database.py - 通用数据库迁移
**用途**: 通用数据库结构更新

```bash
python scripts/migrate_database.py
```

---

### 数据生成脚本

#### generate_test_data.py - 生成测试数据
**用途**: 创建完整的测试数据集

```bash
python scripts/generate_test_data.py
```

**生成内容**:
- 测试用户账号
- 学习会话记录
- 练习记录
- 用户进度数据

---

#### simple_test_data.py - 简单测试数据
**用途**: 快速创建基础测试数据

```bash
python scripts/simple_test_data.py
```

---

#### simulate_learning_records.js - 模拟学习记录
**用途**: 前端学习记录模拟

```bash
node scripts/simulate_learning_records.js
```

---

### 数据导入脚本

#### import_sample_materials.py - 装上样例素材
**用途**: 刚下载代码、还没有词库时，装上 100 个词的样例

```bash
python3 scripts/import_sample_materials.py
```

可以重复运行，样例更新以后再跑一遍就会同步；样例里撤掉的词留在本地的词库里，不删。

---

### 工具脚本

#### pdf_to_md.py - PDF转Markdown
**用途**: 将PDF文档转换为Markdown格式

```bash
# 基本用法
python scripts/pdf_to_md.py input.pdf

# 指定输出文件
python scripts/pdf_to_md.py input.pdf --output output.md
```

---

#### pdf_to_md_advanced.py - PDF转Markdown（高级版）
**用途**: 带更多选项的PDF转换

```bash
# 高级转换
python scripts/pdf_to_md_advanced.py input.pdf --preserve-images --extract-tables
```

**高级选项**:
- `--preserve-images`: 保留图片
- `--extract-tables`: 提取表格
- `--page-range`: 指定页面范围

---

## 📊 使用场景

### 场景1: 首次设置项目
```bash
# 建库、装上样例素材（需要的表后端会自己建）
python3 scripts/import_sample_materials.py
```

### 场景2: 添加新词汇
按 `学习资料制作/制作流程.md` 做成批次素材，放进 `data/learning_materials/` 后重启后端（三、四级），或者跑 `import_hsk12.py`（一、二级）。

### 场景3: 重置测试环境
```bash
# 1. 清空数据库（谨慎）
# 2. 重新迁移
python scripts/migrate_auth.py

# 3. 生成新测试数据
python scripts/generate_test_data.py
```

---

## 🔧 配置说明

### 数据库连接
大部分脚本使用以下默认数据库：
- **主数据库**: `words_extended.db`
- **备用数据库**: `words.db`

如需修改，请编辑脚本顶部的配置。

### 数据路径
学习材料默认路径：
- `data/learning_materials/`（正式素材，不提交）
- `data/sample_materials/`（样例，在仓库里）

---

## 📝 开发新脚本

### Python脚本模板

```python
#!/usr/bin/env python3
"""
脚本描述
"""

import sys
import os

def main():
    """主函数"""
    print("开始执行...")
    # 你的代码
    print("✅ 完成")

if __name__ == "__main__":
    main()
```

### 添加新脚本
1. 在 `scripts/` 目录创建新脚本
2. 添加可执行权限：`chmod +x scripts/your_script.py`
3. 更新本README文档

---

## ⚠️ 注意事项

### 数据库操作
- ⚠️ 运行迁移脚本前请备份数据库
- ⚠️ 不要在生产环境直接运行未测试的迁移
- ⚠️ 测试数据生成会覆盖现有测试数据

### 数据导入
- ⚠️ 检查数据格式是否正确
- ⚠️ 大批量导入前先测试小样本
- ⚠️ 注意数据重复问题

---

## 🐛 故障排查

### 常见问题

#### 1. 数据库锁定
```
database is locked
```
**解决方案**: 确保没有其他进程在访问数据库

#### 2. 导入失败
```
Import failed
```
**解决方案**: 检查数据格式，查看错误日志

#### 3. 权限错误
```
Permission denied
```
**解决方案**: 添加可执行权限
```bash
chmod +x scripts/your_script.py
```

---

## 📖 相关文档

- [开发文档](../docs/core/开发文档.md) - 系统架构
- [测试文档](../docs/core/测试文档.md) - 测试方法
- [测试脚本](../tests/README.md) - 测试脚本说明

---

**最后更新**: 2025年11月22日

