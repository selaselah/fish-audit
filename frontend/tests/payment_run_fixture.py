"""Hold a single isolated worker at persisted milestones for the browser walkthrough."""

import time

from config import CaseError
from storage import Store


class RunStore(Store):
    def claim(self):
        if not (self.root.parent/'release-start').exists():
            return None
        return super().claim()

    def progress(self, case_id, stage, percent, message, activity=None):
        super().progress(case_id,stage,percent,message,activity)
        with self.connect() as db:
            revision=db.execute('SELECT rev+1 FROM cases WHERE id=?',(case_id,)).fetchone()[0]
        if revision==1 and stage in ('prepare','extract','graph','controls','expert') or revision==2 and stage=='expert':
            gate=self.root.parent/f'release-R{revision}-{stage}'
            deadline=time.monotonic()+90
            while not gate.exists():
                if time.monotonic()>deadline:
                    raise RuntimeError('browser did not release '+gate.name)
                time.sleep(.05)
            if revision==2 and gate.read_text()=='interrupt':
                raise CaseError('合成演练在专家复核阶段中断，可沿用已保存的原页。')
