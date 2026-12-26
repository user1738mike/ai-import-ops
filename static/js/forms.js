document.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  const loadingLabel = form.dataset.loadingLabel;
  if (!submitButton || !loadingLabel) {
    return;
  }

  submitButton.disabled = true;
  submitButton.textContent = loadingLabel;
});

document.addEventListener("keydown", (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") {
    return;
  }

  const searchInput = document.querySelector(".global-search input[name='q']");
  if (!(searchInput instanceof HTMLInputElement)) {
    return;
  }

  event.preventDefault();
  searchInput.focus();
  searchInput.select();
});
