const urlInput = document.getElementById("urlInput");
const saveBtn = document.getElementById("saveBtn");
const savedMsg = document.getElementById("savedMsg");

chrome.storage.sync.get("redlineUrl", ({ redlineUrl }) => {
  urlInput.value = redlineUrl || "https://redline.hsingh.app";
});

saveBtn.addEventListener("click", () => {
  const url = urlInput.value.trim().replace(/\/+$/, "") || "https://redline.hsingh.app";
  chrome.storage.sync.set({ redlineUrl: url }, () => {
    urlInput.value = url;
    savedMsg.classList.add("show");
    setTimeout(() => savedMsg.classList.remove("show"), 1500);
  });
});
