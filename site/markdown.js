const button = document.querySelector('#copy-markdown')
const label = button.textContent

const loadMarkdown = async () => {
  const response = await fetch('index.md')
  if (!response.ok) {
    throw new Error(`Got ${response.status}`)
  }
  return new Blob([await response.text()], {type: 'text/plain'})
}

const copyMarkdown = async () => {
  try {
    // Safari only allows copying after a fetch if it's given the promise.
    await navigator.clipboard.write([
      new ClipboardItem({'text/plain': loadMarkdown()})
    ])
    button.textContent = 'Copied!'
  } catch (error) {
    console.error(error)
    button.textContent = "Couldn't copy"
  }
  setTimeout(() => (button.textContent = label), 2000)
}

button.addEventListener('click', () => void copyMarkdown())

button.hidden = false
