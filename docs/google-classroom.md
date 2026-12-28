# Google Classroom for DayOS

The Classroom tab reads the signed-in student's enrolled courses, published classwork, materials, announcements, and their own submission status/assigned grade. Nothing is imported automatically. Each post has **Import selected…** and **Add to-do** actions.

## Selective imports

1. Connect Google Classroom and choose a course.
2. Browse Assignments, Materials, or Announcements. **Load more** follows Google's pagination; search filters the posts currently loaded.
3. Select a post's import action and choose a DayOS subject in the semester selected in the header. A subject can also be created from the course's name.
4. Choose a to-do, an assignment, the post itself, and/or individual attachments. Choose a resource category and optional existing/new subfolder.
5. Save attachment links or, after granting the optional Drive permission, copy the selected Drive files.

Imported resources use the existing Resources/Assignments filesystem, preview, download, rename, move and deletion flows. Saved links are small HTML resource cards with an **Open original** action. They do not download the linked website or video. Google Docs export to PDF, Slides to PPTX, Sheets to XLSX, and Drawings to PDF. Other downloadable Drive files keep their format. There is a 25 MB limit per copied file; Google also imposes its own export limits.

Imports preserve the original Classroom link. Repeating an import to the same subject/folder skips existing copies and preserves local edits. Attachments are identified by their Drive ID or link, so reordering a post's attachments does not change your selection. Removed or replaced selections require refreshing the post. Tasks and assignments imported on separate visits are linked without resetting local edits or completion. Moving a copy or importing it into a different folder creates a distinct destination. Partial file failures are listed individually; retry skips completed imports. Deleting a local copy allows reimport.

Tasks and assignments are independent local copies, not a two-way sync. Importing does not submit coursework, edit Classroom, or keep local status/grades synchronized. Use **Check my submission** for the current Classroom state and **Open Classroom** to submit work. Refresh reloads Google's current data. Due dates/times are converted from Google's UTC representation into `CLASSROOM_TIME_ZONE` (default Asia/Kolkata).

## Configure the deployed website

DayOS deployment: `https://dayos-cockpit.onrender.com`

1. In [Google Cloud Console](https://console.cloud.google.com/), select or create the project owned by the app operator.
2. Enable **Google Classroom API**. Enable **Google Drive API** if file-copy imports will be used.
3. Configure the OAuth consent screen / Google Auth Platform branding, audience and data access. Use Internal only when the Workspace organization supports it; otherwise use External. In Testing mode, add the Google accounts that will connect as test users.
4. Create an OAuth client of type **Web application** with this exact authorized redirect URI (no trailing slash):

   `https://dayos-cockpit.onrender.com/api/integrations/classroom/callback`

5. Add these private environment variables to the Render web service:

| Variable | Value |
| --- | --- |
| `GOOGLE_CLIENT_ID` | The Web OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | The corresponding client secret |
| `GOOGLE_CLASSROOM_APP_URL` | `https://dayos-cockpit.onrender.com` |
| `GOOGLE_CLASSROOM_REDIRECT_URI` | `https://dayos-cockpit.onrender.com/api/integrations/classroom/callback` |
| `GOOGLE_TOKEN_ENCRYPTION_KEY` | Base64 encoding of 32 cryptographically random bytes |
| `CLASSROOM_TIME_ZONE` | `Asia/Kolkata` |

Generate the encryption key once on a trusted terminal:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Keep that key stable across deployments. Losing or replacing it requires each user to reconnect. Do not put any secret in a `VITE_` variable, commit it, or include it in a public client bundle. The service still works without these variables; Classroom displays a setup-pending state. `render.yaml` supplies the app URL, redirect URI and timezone for Blueprint deployments. Add the three private credentials in the Render dashboard; an existing service created outside the Blueprint also needs the URL/timezone values above.

6. Deploy the updated code, sign into DayOS, open **Classroom**, and connect the Google account. Google login and consent happen on Google's site. Choose **Enable file imports** separately when file copies are needed.

College Workspace administrators may restrict third-party apps. External apps using sensitive/restricted scopes may require Google's verification before broad distribution. Google OAuth Testing mode may issue short-lived refresh grants (commonly seven days); reconnect when Google invalidates a grant. `drive.readonly` is broad read access to Drive, so DayOS requests it only through the explicit file-import action, and its download endpoint accepts only attachments re-fetched from the selected Classroom post.

## Requested scopes

Basic connection: `openid`, `email`, `classroom.courses.readonly`, `classroom.coursework.me.readonly`, `classroom.courseworkmaterials.readonly`, and `classroom.announcements.readonly` (Classroom scopes have the `https://www.googleapis.com/auth/` prefix).

Optional file copies: `https://www.googleapis.com/auth/drive.readonly`.

Refresh/access tokens stay on the server in authenticated encrypted records bound to the DayOS user. OAuth uses an expiring, single-use state bound to both the initiating browser cookie and DayOS account, plus PKCE. The callback requires the same DayOS session. Disconnect removes local credentials and attempts Google's revocation endpoint while retaining imported content.

## Local development and validation

Use Node 24, as configured by `.node-version` and the deployment image. For local OAuth, set the app URL to `http://localhost:5173` and register/set the callback as `http://localhost:3001/api/integrations/classroom/callback`. Keep the hostname consistent so the DayOS and OAuth cookies reach both ports. Production callbacks require HTTPS.

```powershell
npm run typecheck
npm run test:classroom
npm run build
```

The Classroom tests use temporary SQLite and mocked Google responses. They never read `.env`, access real Google data, or write the app database. They cover account/browser binding, pagination, timezones, selective/deduplicated imports, permissions, partial failures, download limits, refresh, and disconnect. Real Google OAuth/API access still needs the production configuration and a user's consent to verify end to end.

Imported tasks/files/assignments participate in the existing JSON backup, including their source URLs and duplicate-detection IDs. OAuth credentials are deliberately excluded from backups and the Turso migration script; reconnect Google after moving to a different database. Existing S3-backed file backups retain the app's existing behavior: JSON contains metadata, not a standalone copy of S3 objects.

## Official references

- [Web-server OAuth flow](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Classroom authorization scopes](https://developers.google.com/workspace/classroom/guides/auth)
- [Coursework API](https://developers.google.com/workspace/classroom/reference/rest/v1/courses.courseWork/list)
- [Student submissions](https://developers.google.com/workspace/classroom/reference/rest/v1/courses.courseWork.studentSubmissions/list)
- [Drive downloads and exports](https://developers.google.com/workspace/drive/api/guides/manage-downloads)
