import { defineComponent } from 'vue';

const OrderCard = defineComponent({
  props: { orderId: String },
});

class PaymentFailed extends Error {}

describe('order card', () => {
  it('fails', () => {
    expect(() => { throw new PaymentFailed(); }).toThrow();
  });
});
