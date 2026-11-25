const verifyJob = {
  command_template: 'healthmd status --job <JOB_UUID>',
  description: 'Verify the exact durable job ID and current state.',
};
const sharedErrors = {
  direct_cancellation_pending: {
    message: 'Cancellation is pending delivery to the authenticated mobile source.',
    next_actions: [{
      command_template: 'healthmd status --job <JOB_UUID>',
      description: 'Keep the source app foreground and inspect acknowledgement state.',
    }],
  },
  direct_job_busy: {
    message: 'Another process is using this durable direct job.',
    next_actions: [
      { action: 'Wait for the other Health.md CLI process using this durable job to finish.' },
      { command_template: 'healthmd status --job <JOB_UUID>',
        description: 'Inspect durable state after the other process releases the job.' },
    ],
  },
  job_not_found: {
    message: 'The durable direct job was not found.',
    next_actions: [verifyJob],
  },
  job_expired: {
    message: 'The durable direct job expired after seven days.',
    next_actions: [verifyJob],
  },
  direct_job_not_resumable: {
    message: 'The durable direct job cannot resume from its current state.',
    next_actions: [verifyJob],
  },
  direct_device_not_paired: {
    message: 'The selected mobile source is not paired.',
    next_actions: [
      { command: 'healthmd direct devices',
        description: 'Check which mobile sources are trusted locally and copy an exact installation UUID.' },
      { command: 'healthmd direct pair', description: 'Pair an open mobile app when no usable trust exists.' },
    ],
  },
} as const;

export function jobCommandHelp(command: 'cancel' | 'resume') {
  return { command: `healthmd ${command} --help`, description: 'Review accepted arguments and examples.' };
}

export function jobCommandError(command: 'cancel' | 'resume', code: unknown) {
  if (typeof code !== 'string' || !Object.hasOwn(sharedErrors, code)) return undefined;
  const error = sharedErrors[code as keyof typeof sharedErrors];
  const help = jobCommandHelp(command);
  const needsHelp = code === 'job_not_found' || code === 'job_expired' || code === 'direct_job_not_resumable';
  return {
    command: `healthmd ${command}`,
    error: code,
    help_command: help.command,
    message: error.message,
    next_actions: needsHelp ? [...error.next_actions, help] : error.next_actions,
    schema: 'healthmd.cli_error', schema_version: 1, status: 'failure',
  };
}
