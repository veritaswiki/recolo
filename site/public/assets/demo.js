(() => {
  const root = document.querySelector('[data-demo]');
  if (!root) return;
  const reveal = root.querySelector('[data-reveal]');
  const answer = root.querySelector('[data-answer]');
  const ratings = root.querySelector('[data-ratings]');
  const result = root.querySelector('.demo-result');
  const reset = root.querySelector('[data-reset]');
  const dot = root.querySelector('[data-dot]');
  const intro = result.textContent;
  const show = () => {answer.hidden=false;reveal.hidden=true;ratings.hidden=false;result.textContent=intro;ratings.querySelector('button').focus({preventScroll:true});};
  reveal.addEventListener('click',show);
  ratings.querySelectorAll('button').forEach(b => b.addEventListener('click',() => {
    result.textContent=b.dataset.result;
    dot.style.left=`${b.dataset.at}%`;
    ratings.hidden=true;
    reset.hidden=false;
    reset.focus({preventScroll:true});
  }));
  reset.addEventListener('click',() => {answer.hidden=true;reveal.hidden=false;ratings.hidden=true;reset.hidden=true;result.textContent=intro;dot.style.left='0';reveal.focus({preventScroll:true});});
})();
