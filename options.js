// Settings page: shows the current settings and saves each one as soon as it changes.

// How long the "Saved" message shows before it is removed
const STATUS_SHOW_MS = 300;

let status;
let hideTimer;

document.addEventListener('DOMContentLoaded', async () => {
  status = document.getElementById('status');
  const settings = await getSettings();

  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    for (const input of document.querySelectorAll(`input[name="${key}"]`)) {
      input.checked = input.value === settings[key];
      input.addEventListener('change', async () => {
        try {
          await setSetting(key, input.value);
          showStatus("Saved");
        } catch (e) {
          console.error(e);
          showStatus("Couldn't save that setting.", true);
        }
      });
    }
  }
});

// Shows a message under the settings. "Saved" disappears after 300 ms.
// An error stays until the next change.
function showStatus(text, isError = false) {
  clearTimeout(hideTimer);

  status.textContent = text;
  status.classList.toggle('error', isError);
  status.classList.add('visible');

  if (!isError) {
    hideTimer = setTimeout(() => {
      status.classList.remove('visible');
    }, STATUS_SHOW_MS);
  }
}
