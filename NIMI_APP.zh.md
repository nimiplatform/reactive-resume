# Reactive Resume

创建简历、预览实际分页，并为不同岗位保留独立副本。桌面工作区包含原版编辑器、模板、申请跟踪和求职信。进入工作区后，还需登录自己的 Reactive Resume 业务账号。

## 建立第一份简历

在工作台选择「开始空白」「尝试样品」或导入文档。在页面预览旁编辑各栏目，完成后选择「下载为 PDF 文档」。需要在不同工作区继续编辑时，可导出 JSON 备份。

## 使用助手修改内容

在「模型设置」里选择文本生成模型。打开编辑器中的「助手」，勾选允许共享的材料，描述想调整的内容。确认窗口会显示本次请求的目的地。核对原文、建议和引用依据后再接受，修改会保存到副本。选择云端模型时，所选材料会通过 Nimi 发送到该连接器。面试练习的语音转写和语音合成可分别配置。

## 数据保存与公开分享

主 PC 用 PostgreSQL 保存简历，上传的文件也保存在本机。Windows 数据位于 `%APPDATA%/Reactive Resume/`，macOS 位于 `~/Library/Application Support/Reactive Resume/`。开发版和本地导入安装版使用不同的宿主配置，可用 JSON 导出和导入迁移文档。

如需发布，打开「分享」，填写自己控制的 Reactive Resume 实例的 HTTPS 地址及该实例的个人 API key。「发送私密副本」会传送整份已保存的简历，包括隐藏栏目和联系方式。前往目标实例检查照片、密码和下载设置，再开启公开链接。访问统计、关闭分享和更新公开版本均在该实例操作。

## 可用范围与帮助

Windows 开发版已实测保存简历、将模型建议应用到副本、导出并重新导入三页 PDF，以及把面试回答录音转成文字。Windows 安装版需要正式 Nimi Runtime 服务。浏览器入口目前可进行 Nimi 登录，独立业务登录和访问主 PC 文档仍在适配中。面试问题朗读、助手分析音频附件仍待验收。macOS 和外部实例发布尚未实测。

Reactive Resume 由 Amruth Pillai 和贡献者开发，采用 MIT 许可证。[用户指南](https://docs.rxresu.me) · [Nimi 版本问题反馈](https://github.com/nimiplatform/reactive-resume/issues)
