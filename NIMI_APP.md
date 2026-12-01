# Reactive Resume

Create a resume, preview its pages and tailor a copy for a job. The desktop workspace includes the original resume editor, templates, application tracker and cover letters. You sign into Reactive Resume separately from Nimi.

## Make your first resume

Open **Dashboard** and choose **Start blank**, **Try a sample** or **Import**. Edit a section next to the page preview. **Download PDF** exports the document. Keep a JSON export when you want to move an editable resume between workspaces.

## Work with the assistant

Open **Model settings** and choose a text model. In the editor, open **Assistant**, enable the materials you want to share and describe the change. The consent dialog identifies the destination. Review the wording and cited evidence before accepting a suggestion into a copy. A cloud model receives the selected material through Nimi. Voice practice has separate transcription and speech selections.

## Storage and sharing

The PC stores resumes and uploads in a PostgreSQL workspace under `%APPDATA%/Reactive Resume/` on Windows or `~/Library/Application Support/Reactive Resume/` on macOS. Development and imported installations have separate host profiles. Use JSON export and import to move documents between them.

To publish, open **Share** and enter the HTTPS origin of a Reactive Resume instance you control and a personal API key for that instance. **Send a private copy** sends the complete saved resume, including hidden sections and contact details. Open the copy on the receiving instance, check any photos and privacy settings, then enable its public link. Manage passwords, visitor statistics and withdrawal on that instance.

## Availability and help

The Windows development workspace has been used to save a resume, apply a model suggestion to a copy, export and re-import a three-page PDF, transcribe a recorded interview answer and play a synthesized question. An installed Windows package needs the official Nimi Runtime service. The hosted browser entry currently provides Nimi sign-in. Independent Reactive Resume login and access to PC documents from that browser are pending. Direct audio-file analysis in the assistant returned a provider timeout during verification. macOS and publication to an external instance have not been tested.

Reactive Resume is by Amruth Pillai and contributors, under the MIT License. [User guide](https://docs.rxresu.me) · [Nimi edition support](https://github.com/nimiplatform/reactive-resume/issues)
