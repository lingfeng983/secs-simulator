import { useState } from 'react';
import { readActor, saveActor } from '../../api';
import { FieldRow } from '../../shared/ui/FieldLabel';
import { Modal } from '../../shared/ui/Modal';

/**
 * 署名：告诉别人这台设备是谁在改。
 *
 * <p>本工具不做登录（ADR-0018），但多个人同时连同一个后端时，操作记录里清一色的
 * 「local」回答不了"这条配置是谁改的"。这里填的名字随请求带过去写进操作记录，
 * 清单里也会显示「谁正在编辑」。它是给人看的标记，不是凭据：谁都能填别人的名字，
 * 也没有任何权限跟着它走（ADR-0023）。</p>
 */
export function ActorNameButton(): JSX.Element {
  const [name, setName] = useState(readActor);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');

  const openModal = (): void => {
    setDraft(name);
    setOpen(true);
  };

  const apply = (next: string): void => {
    saveActor(next);
    setName(readActor());
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        className={`actor-chip${name === '' ? '' : ' named'}`}
        onClick={openModal}
        title={name === ''
          ? '署名：填上你的名字，操作记录里就能看出是谁改的（不做登录，名字只是给人看的）'
          : `你署名的是「${name}」；点击修改或清除`}
      >
        {name === '' ? '未署名' : name}
      </button>
      <Modal
        open={open}
        title="署名"
        onClose={() => setOpen(false)}
        footer={(
          <>
            {name !== '' && (
              <button type="button" onClick={() => apply('')}>清除署名</button>
            )}
            <button type="button" onClick={() => setOpen(false)}>取消</button>
            <button type="button" className="primary" onClick={() => apply(draft)}>保存</button>
          </>
        )}
      >
        <div className="modal-form">
          <FieldRow
            label="你的名字"
            help="填了之后，你做的改动在操作记录里会写这个名字，别人也能在清单里看到是你在编辑。留空则不署名。这个工具不做登录，名字只是给人看的，谁都能填别人的名字。"
          >
            <input
              value={draft}
              maxLength={40}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="例如：张工"
              aria-label="你的名字"
            />
          </FieldRow>
        </div>
      </Modal>
    </>
  );
}
