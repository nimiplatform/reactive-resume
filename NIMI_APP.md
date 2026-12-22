# Reactive Resume

Create a resume, preview its pages and tailor a copy for a job. The desktop workspace includes the original resume editor, templates, application tracker and cover letters. You sign into Reactive Resume separately from Nimi.

## Make your first resume

Open **Dashboard** and choose **Start blank**, **Try a sample** or **Import**. Edit a section next to the page preview. **Download PDF** exports the document. Keep a JSON export when you want to move an editable resume between workspaces.

## Work with the assistant

Use the Nimi button at the edge of the window to choose a text model. In the editor, open **Assistant**, enable the materials you want to share and describe the change. The consent dialog identifies the destination. Review the wording and cited evidence before accepting a suggestion into a copy. A cloud model receives the selected material through Nimi. Voice practice has separate transcription and speech selections.

## Edit one resume in your browser

You can edit and preview the sample resume or download a PDF directly in your browser without signing in. To work on a personal resume, keep Reactive Resume open on your PC and sign in to the business account that owns the resume. In the browser, choose **Request connection** (signing in to Nimi when prompted). Open the resume in the desktop editor, choose **Connect a browser**, compare the request number and allow it.

For one hour, signed-in sessions of that Web App source under your Nimi account can read this entire document, edit its headline and summary, and download a PDF. The writing assistant asks before sending the headline and summary to your selected model. **Use this wording** puts the suggestion in your draft. **Save on PC** writes the changes to the original document. If another editor saves first, review the newer version before saving your draft.

Closing a resume in a tab leaves your Nimi account signed in. To revoke the grant, choose **End browser access** in the desktop editor. Closing the desktop app or ending its business account session also ends access. Keep using the desktop editor for the other sections, templates, applications and publishing.

## Storage and sharing

The PC stores resumes and uploads in a PostgreSQL workspace under `%APPDATA%/Reactive Resume/` on Windows or `~/Library/Application Support/Reactive Resume/` on macOS. Development and imported installations have separate host profiles. Use JSON export and import to move documents between them.

To publish, open **Share** and enter the HTTPS origin of a Reactive Resume instance you control and a personal API key for that instance. **Send a private copy** sends the complete saved resume, including hidden sections and contact details. Open the copy on the receiving instance, check any photos and privacy settings, then enable its public link. Manage passwords, visitor statistics and withdrawal on that instance.

## Availability and help

For desktop editing, keep Nimi Home and its Runtime available on the same PC. Voice practice needs separate transcription and speech models. If the browser cannot find a resume service, open the desktop app and check in Nimi Home that this Web App can request, read and save a selected resume.

Reactive Resume is by Amruth Pillai and contributors, under the MIT License. [User guide](https://docs.rxresu.me) · [Nimi edition support](https://github.com/nimiplatform/reactive-resume/issues)
